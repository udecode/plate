import type { BlockOptions } from '../grammar/blocks';
import {
  isTagAhead,
  references,
  registeredTagAt,
  sizeAt,
  type Syntax,
} from '../grammar/text';
import type {
  MdxJsxFlowElement,
  MdxJsxTextElement,
  Point,
  Position,
  Root,
  Text,
} from '../mdast';
import {
  copyEscapes,
  type ReadOptions,
  readMarkdown,
  sourcePoints,
  type TagMarker,
} from '../read';

/**
 * Registered Plate tags are `<name …>` elements whose names features register.
 * They become `mdxJsxFlowElement` and `mdxJsxTextElement` nodes, the usual
 * mdast shape of such elements. Every other `<` stays CommonMark.
 */
export type MarkdownTagKind = 'block' | 'inline';
export type MarkdownTagRegistry = ReadonlyMap<string, MarkdownTagKind>;
type MarkdownTagRepair = 'misplaced' | 'unclosed' | 'unmatched';
export type MarkdownTagElement = MdxJsxFlowElement | MdxJsxTextElement;

/** Where the tags of an element stood. */
type TagPlace = {
  atEnd?: boolean;
  close?: Position;
  open: Position;
  raw: string;
  repair?: 'unclosed';
};

type TagData = {
  markdownTag?: TagPlace;
  /** The closing half of a demoted tag. Its opening half has the report. */
  markdownTagClose?: boolean;
  markdownTagRepair?: 'misplaced' | 'unmatched';
};

type TagTreeNode = {
  children?: TagTreeNode[];
  data?: TagData;
  position?: Position;
  type: string;
  value?: string;
};

type TagElement = TagTreeNode & {
  attributes: TagMarker['tag']['attributes'];
  children: TagTreeNode[];
  data: { markdownTag: TagPlace };
  name: string;
  position: Position;
};

/** A position with offsets, which the tree of another parser may lack. */
type Range = { end: Required<Point>; start: Required<Point> };

const rangeOf = ({ position }: TagTreeNode): Range | undefined =>
  position?.start.offset === undefined || position.end.offset === undefined
    ? undefined
    : (position as Range);

export const MARKDOWN_TAG_NAME = /^[A-Za-z][\w-]*$/;

const VOID_TAGS = new Set(
  'area base br col embed hr img input link meta source track wbr'.split(' ')
);

export const getMarkdownTagRepair = (node: {
  data?: unknown;
}):
  | Readonly<{ atEnd: boolean; repair: MarkdownTagRepair; reported: boolean }>
  | undefined => {
  const data = node.data as TagData | undefined;

  if (data?.markdownTagRepair) {
    return {
      atEnd: false,
      repair: data.markdownTagRepair,
      reported: !data.markdownTagClose,
    };
  }
  if (data?.markdownTag?.repair) {
    return {
      atEnd: data.markdownTag.atEnd ?? false,
      repair: data.markdownTag.repair,
      reported: true,
    };
  }

  return undefined;
};

/** A tag without its partner is only text in HTML, but no other reader takes such MDX. */
export const getRepairImpact = ({
  lossPolicy,
  mdx,
}: Readonly<{ lossPolicy: 'allow' | 'reject'; mdx: boolean }>) =>
  ({
    impact: mdx ? 'lossy' : 'lossless',
    severity: mdx && lossPolicy === 'reject' ? 'error' : 'warning',
  }) as const;

const markerOf = (node: TagTreeNode | undefined): TagMarker | undefined =>
  node?.type === 'markdownTagMarker' ? (node as TagMarker) : undefined;

const isPaired = ({ empty, name }: TagMarker['tag']) =>
  !empty && !VOID_TAGS.has(name.toLowerCase());

const nameOf = (node: TagTreeNode) =>
  (node as unknown as MarkdownTagElement).name ?? '';

const isSpaceText = ({ type, value = '' }: TagTreeNode) =>
  type === 'text' && value.trim() === '';

const closeUnclosed = ({ children, data, position }: TagElement) => {
  const last = children.at(-1)?.position;

  data.markdownTag.repair = 'unclosed';
  if (last) position.end = { ...last.end };
};

const paragraphOf = (children: TagTreeNode[]): TagTreeNode => {
  const start = children[0]?.position?.start;
  const end = children.at(-1)?.position?.end;

  return {
    children,
    position: start && end ? { end, start } : undefined,
    type: 'paragraph',
  };
};

/** Whether the opener at `from` has no partner among the nodes behind it. */
const isLeftOpen = (nodes: readonly TagTreeNode[], from: number): boolean => {
  const name = markerOf(nodes[from])?.tag.name;
  let depth = 0;

  for (let i = from; i < nodes.length; i += 1) {
    const tag = markerOf(nodes[i])?.tag;

    if (!tag || tag.name !== name || tag.empty) continue;
    depth += tag.closing ? -1 : 1;
    if (depth === 0) return false;
  }

  return true;
};

/**
 * Tags pair among the siblings of one container, so an unbalanced tag can
 * never leave its paragraph, list item or quote. Block openers that lead a
 * paragraph move out of it when a closing tag follows among its siblings, as in
 * `<details><summary>Title</summary>`, then the body and `</details>`. Returns
 * where the first paragraph starts that a closing tag below could still change.
 */
const pairTags = (tree: TagTreeNode, tags: MarkdownTagRegistry): number => {
  let unsure = Number.POSITIVE_INFINITY;
  const blockOpener = (node: TagTreeNode | undefined) => {
    const marker = markerOf(node);
    const { tag } = marker ?? {};

    return tag &&
      !tag.closing &&
      isPaired(tag) &&
      tags.get(tag.name) === 'block'
      ? marker
      : undefined;
  };

  const findLeadingOpeners = ({ children: kids = [] }: TagTreeNode) => {
    const behindSpace = (from: number) => {
      let at = from;

      while (at < kids.length && isSpaceText(kids[at])) at += 1;

      return at;
    };

    for (let i = 0; i < kids.length; i += 1) {
      let opener = blockOpener(kids[i]);

      if (!opener) continue;
      const isFirst = behindSpace(0) === i;
      const previous = kids[i - 1];
      const text = previous?.type === 'text' ? (previous.value ?? '') : '';

      if (!isFirst && !/\n[ \t]*$/.test(text)) continue;
      const openers: TagMarker[] = [];
      let at = i;

      // An opener moves only before another one, never before a stray tag's text.
      while (opener && isLeftOpen(kids, at)) {
        const next = behindSpace(at + 1);
        const following = blockOpener(kids[next]);

        if (!following) break;
        openers.push(opener);
        opener = following;
        at = next;
      }
      if (openers.length === 0) continue;
      const before = isFirst ? [] : kids.slice(0, i - 1);

      if (!isFirst) {
        const value = text.replace(/\n[ \t]*$/, '');

        if (value) before.push({ ...previous, value });
      }

      return { after: kids.slice(at), before, openers };
    }

    return null;
  };

  const hasLaterCloser = (
    siblings: readonly TagTreeNode[],
    from: number,
    name: string
  ): boolean => {
    let depth = 0;

    for (let i = from; i < siblings.length; i += 1) {
      const sibling = siblings[i];
      const tag = markerOf(sibling)?.tag;

      if (tag?.name === name && isPaired(tag)) {
        depth += tag.closing ? -1 : 1;
        if (depth < 0) return true;
      } else if (sibling.type === 'paragraph') {
        const { openers = [] } = findLeadingOpeners(sibling) ?? {};

        depth += openers.filter(
          ({ tag: { name: own } }) => own === name
        ).length;
      }
    }

    return false;
  };

  const withoutLeadingOpeners = (
    paragraph: TagTreeNode,
    siblings: readonly TagTreeNode[],
    at: number
  ): TagTreeNode[] => {
    const found = findLeadingOpeners(paragraph);

    if (!found) return [paragraph];
    const { after, before, openers } = found;
    const unmatched = openers.findIndex(
      ({ tag }) => !hasLaterCloser(siblings, at + 1, tag.name)
    );
    const count = unmatched === -1 ? openers.length : unmatched;

    if (unmatched !== -1 && siblings === tree.children) {
      unsure = Math.min(unsure, paragraph.position?.start.offset ?? 0);
    }
    if (count === 0) return [paragraph];

    return [
      ...(before.length > 0 ? [paragraphOf(before)] : []),
      ...openers
        .slice(0, count)
        .map((opener): TagMarker => ({ ...opener, flow: true })),
      paragraphOf([...openers.slice(count), ...after]),
    ];
  };

  const pair = (parent: TagTreeNode): void => {
    if (!parent.children) return;
    const siblings = parent.children;
    const out: TagTreeNode[] = [];
    const stack: TagElement[] = [];
    const add = (node: TagTreeNode): void => {
      (stack.at(-1)?.children ?? out).push(node);
    };
    const place = (node: TagTreeNode) => {
      const found = markerOf(node);

      if (!found) {
        pair(node);
        add(node);

        return;
      }
      const { flow, position, raw, tag } = found;

      if (tag.closing) {
        const index = stack.findLastIndex(({ name }) => name === tag.name);

        if (index === -1) {
          add({
            data: { markdownTagRepair: 'unmatched' },
            position,
            type: 'html',
            value: raw,
          });

          return;
        }
        const [element, ...inner] = stack.splice(index);

        for (const open of inner.reverse()) closeUnclosed(open);
        element.data.markdownTag.close = position;
        element.position.end = { ...position.end };

        return;
      }
      const element: TagElement = {
        attributes: tag.attributes,
        children: [],
        data: { markdownTag: { open: position, raw } },
        name: tag.name,
        position: { end: { ...position.end }, start: { ...position.start } },
        type: flow ? 'mdxJsxFlowElement' : 'mdxJsxTextElement',
      };

      add(element);
      if (isPaired(tag)) stack.push(element);
    };

    siblings.forEach((child, at) => {
      if (parent.type !== 'paragraph' && child.type === 'paragraph') {
        withoutLeadingOpeners(child, siblings, at).forEach(place);
      } else place(child);
    });
    for (const open of stack.reverse()) closeUnclosed(open);
    parent.children = out;
  };

  pair(tree);

  return unsure;
};

/** Behind up to four columns of space. */
const behindIndent = (text: string): number => {
  let column = 0;
  let at = 0;

  for (; column < 4 && (text[at] === ' ' || text[at] === '\t'); at += 1) {
    column += text[at] === ' ' ? 1 : 4 - (column % 4);
  }

  return at;
};

/** Reads the source of a block again, behind what `indentOf` each line has. */
const reread = (
  { end, start }: Range,
  source: string,
  point: (offset: number) => Point,
  read: (text: string, isLast: boolean) => TagTreeNode,
  indentOf: (line: string) => number,
  isUnfinished = false
): TagTreeNode[] => {
  const isLast = isUnfinished && !source.slice(end.offset).trim();
  const stop = isLast ? source.length : end.offset;
  const prefix = start.column - 1;
  const starts: number[] = [];
  const texts: string[] = [];
  let at = start.offset - prefix;

  while (at < stop) {
    const from = at + prefix;

    at += sizeAt(/[^\r\n]*/y, source, at);
    const line = source.slice(from, at);
    const indent = indentOf(line);

    starts.push(from + indent);
    texts.push(line.slice(indent));
    at += sizeAt(/\r\n?|\n/y, source, at);
  }
  // The last line is whole, although nothing stands behind it yet.
  if (isLast && /[\r\n]$/.test(source)) {
    starts.push(stop);
    texts.push('');
  }
  const text = texts.join('\n');
  const pointIn = sourcePoints(text);
  const move = ({ offset = 0 }: Point): Point => {
    const { column, line } = pointIn(offset);

    return point(starts[line - 1] + column - 1);
  };
  const moveRange = (range: Position): Position => ({
    end: move(range.end),
    start: move(range.start),
  });
  const moveNode = (node: TagTreeNode): void => {
    const tag = node.data?.markdownTag;

    if (node.position) node.position = moveRange(node.position);
    if (tag) {
      tag.open = moveRange(tag.open);
      if (tag.close) tag.close = moveRange(tag.close);
    }
    node.children?.forEach(moveNode);
  };
  const { children = [] } = read(text, isLast);

  children.forEach(moveNode);

  return children;
};

/**
 * Older MDX output indents children two spaces per level, so deep content
 * reaches the indent of a code block. A registered block element holds fenced
 * code only, so indented code directly inside one is read again as Markdown.
 */
const rereadIndentation = (
  tree: TagTreeNode,
  source: string,
  point: (offset: number) => Point,
  read: (text: string, isLast: boolean) => TagTreeNode,
  isUnfinished: boolean
): void => {
  const visit = (node: TagTreeNode): void => {
    if (!node.children) return;
    if (node.type === 'mdxJsxFlowElement') {
      node.children = node.children.flatMap((child) => {
        const range = child.type === 'code' ? rangeOf(child) : undefined;

        return range &&
          !/^[ \t]{0,3}(?:`{3}|~{3})/.test(source.slice(range.start.offset))
          ? reread(range, source, point, read, behindIndent, isUnfinished)
          : [child];
      });
    }
    node.children.forEach(visit);
  };

  visit(tree);
};

const EDGE = {
  end: /(?:\r\n|\r|\n)[ \t]*$/,
  start: /^[ \t]*(?:\r\n|\r|\n)/,
};

/**
 * A line that holds only a registered block element is a block, also inside a
 * paragraph (`<summary>Title</summary>`, then body text). A block tag anywhere
 * else in a line is literal source.
 */
const placeBlocks = (
  tree: TagTreeNode,
  tags: MarkdownTagRegistry,
  source: string,
  point: (offset: number) => Point
): void => {
  const isBlockElement = (
    node: TagTreeNode
  ): node is TagTreeNode & { children: TagTreeNode[] } =>
    node.type === 'mdxJsxTextElement' && tags.get(nameOf(node)) === 'block';
  const sourceOf = ({ position, value }: TagTreeNode): string =>
    position
      ? source.slice(position.start.offset, position.end.offset)
      : (value ?? '');
  // The source decides, since an escaped line ending is content.
  const isLayout = (node: TagTreeNode) =>
    node.type === 'text' && sourceOf(node).trim() === '';
  const hasEdge = (node: TagTreeNode | undefined, side: 'end' | 'start') =>
    node?.type === 'text' && EDGE[side].test(sourceOf(node));

  const trimText = (
    node: TagTreeNode,
    side: 'end' | 'start'
  ): TagTreeNode | null => {
    const edge = node.type === 'text' ? EDGE[side].exec(sourceOf(node)) : null;
    const text = node.value ?? '';
    const isAtEnd = side === 'end';

    if (!edge || !(isAtEnd ? text.endsWith('\n') : text.startsWith('\n'))) {
      return node;
    }
    const value = isAtEnd ? text.slice(0, -1) : text.slice(1);

    if (!value) return null;
    const range = rangeOf(node);
    const { length } = edge[0];
    const trimmed: TagTreeNode = { ...node, value };

    if (range) {
      const { end, start } = range;

      trimmed.position = isAtEnd
        ? { end: point(end.offset - length), start }
        : { end, start: point(start.offset + length) };
    }

    copyEscapes(node as Text, trimmed as Text, isAtEnd ? 0 : -1);

    return trimmed;
  };

  const splitParagraph = (paragraph: TagTreeNode): TagTreeNode[] => {
    const { children: kids = [] } = paragraph;

    if (!kids.some(isBlockElement)) return [paragraph];
    const isAlone = (at: number) =>
      (hasEdge(kids[at - 1], 'end') || kids.slice(0, at).every(isLayout)) &&
      (hasEdge(kids[at + 1], 'start') || kids.slice(at + 1).every(isLayout));
    const result: TagTreeNode[] = [];
    let line: TagTreeNode[] = [];
    let isBehindBlock = false;
    const flush = () => {
      const tail = line.pop();
      const last = tail && trimText(tail, 'end');

      if (last) line.push(last);
      if (!line.every(isLayout)) result.push(paragraphOf(line));
      line = [];
    };

    kids.forEach((child, at) => {
      if (isBlockElement(child) && isAlone(at)) {
        const { children, position } = child;

        flush();
        result.push({
          ...child,
          children:
            children.length > 0
              ? [{ children, position, type: 'paragraph' }]
              : [],
          type: 'mdxJsxFlowElement',
        });
        isBehindBlock = true;

        return;
      }
      const kept = isBehindBlock ? trimText(child, 'start') : child;

      isBehindBlock = false;
      if (kept) line.push(kept);
    });
    flush();

    return result;
  };

  const literal = (
    value: string,
    position: Position,
    data?: TagData
  ): TagTreeNode => ({
    data: { ...data, markdownTagRepair: 'misplaced' },
    position,
    type: 'html',
    value,
  });

  const demote = (node: TagTreeNode): void => {
    if (!node.children) return;
    node.children = node.children.flatMap((child) => {
      const isBlock = isBlockElement(child);

      if (node.type === 'tableCell' && isBlock && child.children.length === 0) {
        return [child];
      }
      demote(child);
      const tag = child.data?.markdownTag;

      if (!isBlock || !tag) return [child];

      return [
        literal(tag.raw, tag.open),
        ...child.children,
        ...(tag.close
          ? [
              literal(`</${nameOf(child)}>`, tag.close, {
                markdownTagClose: true,
              }),
            ]
          : []),
      ];
    });
  };

  const visit = (node: TagTreeNode): void => {
    if (!node.children) return;
    node.children = node.children.flatMap((child) =>
      child.type === 'paragraph' ? splitParagraph(child) : [child]
    );
    for (const child of node.children) {
      if (/^(?:heading|paragraph|tableCell)$/.test(child.type)) demote(child);
      else visit(child);
    }
  };

  visit(tree);
};

const markUnclosedAtEnd = (tree: TagTreeNode, source: string): void => {
  const end = source.trimEnd().length;
  const visit = ({ children, data, position }: TagTreeNode): void => {
    const tag = data?.markdownTag;

    if (tag?.repair && (position?.end.offset ?? 0) >= end) tag.atEnd = true;
    children?.forEach(visit);
  };

  visit(tree);
};

/**
 * Turns the tag markers of a tree into elements, each in its place. Returns
 * where the first line starts that source below may still change.
 */
const placeTags = (
  root: Root,
  source: string,
  tags: MarkdownTagRegistry,
  read: (source: string, isLast: boolean) => Root,
  isUnfinished = false
): number => {
  const tree = root as unknown as TagTreeNode;
  const point = sourcePoints(source);
  const unsure = pairTags(tree, tags);

  rereadIndentation(
    tree,
    source,
    point,
    (inner, isLast) => read(inner, isLast),
    isUnfinished
  );
  placeBlocks(tree, tags, source, point);

  return unsure;
};

const PHRASING =
  /^(?:delete|emphasis|heading|link|linkReference|paragraph|strong|tableCell)$/;

/**
 * Finds the registered tags in a tree that another parser made, where they are
 * HTML: one node per tag inside a line, and whole blocks of lines elsewhere.
 */
export const adoptTags = (
  root: Root,
  source: string,
  syntax: Syntax,
  read: (source: string) => Root
): void => {
  const tree = root as unknown as TagTreeNode;
  const point = sourcePoints(source);
  let hasTags = false;
  const visit = (node: TagTreeNode): void => {
    if (!node.children) return;
    node.children = node.children.flatMap((child): TagTreeNode[] => {
      const { type, value = '' } = child;
      const range = rangeOf(child);

      if (type !== 'html' || !range || !isTagAhead(value, 0, syntax)) {
        visit(child);

        return [child];
      }
      if (!PHRASING.test(node.type)) {
        hasTags = true;

        return reread(
          range,
          source,
          point,
          (text) => readMarkdown(text, syntax).tree,
          () => 0
        );
      }
      const tag = registeredTagAt(value, 0, syntax);

      if (tag?.to !== value.length) return [child];
      const marker: TagMarker = {
        flow: false,
        position: range,
        raw: value,
        tag,
        type: 'markdownTagMarker',
      };

      hasTags = true;

      return [marker];
    });
  };

  visit(tree);
  if (!hasTags || !syntax.tags) return;
  placeTags(root, source, syntax.tags, read);
  markUnclosedAtEnd(tree, source);
};

/** Reads a source, and gives each registered tag its place in the tree. */
export const readTaggedMarkdown = (
  source: string,
  syntax: Syntax,
  options: BlockOptions & ReadOptions = {}
): ReturnType<typeof readMarkdown> => {
  const { maxDepth, separate, unfinished } = options;
  const { tags } = syntax;
  const readPart = (text: string, how: BlockOptions & ReadOptions) => {
    const read = readMarkdown(text, syntax, how);

    if (!read.hasTags || !tags) return read;
    const { refs, tree } = read;
    const unsure = placeTags(
      tree,
      text,
      tags,
      (inner, isLast) =>
        readPart(inner, {
          maxDepth,
          // What the inner text defines stays in there.
          refs: { ...references(refs), seen: refs.seen },
          separate,
          unfinished: isLast ? unfinished : undefined,
        }).tree,
      !!how.unfinished
    );

    return { ...read, unsure: Math.min(read.unsure, unsure) };
  };
  const read = readPart(source, options);

  if (read.hasTags) {
    markUnclosedAtEnd(read.tree, source);
  }

  return read;
};

const ATTRIBUTE_ESCAPES: Record<string, string> = {
  '\0': '&#0;',
  '\n': '&#10;',
  '\r': '&#13;',
  '"': '&quot;',
  '&': '&amp;',
  '|': '&#124;',
};

/** Keeps an attribute value on one line and inside a table cell. */
export const escapeMarkdownTagAttribute = (value: string): string =>
  value.replaceAll(/["&\n\r|\0]/g, (char) => ATTRIBUTE_ESCAPES[char]);
