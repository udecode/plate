import type { Text as MdText, Point, Root } from '../mdast';
import { preserveCharacterReferenceMeta } from './markdownBreaks';
import type { TagTreeNode } from './markdownTagsPair';
import type {
  MarkdownTagElement,
  MarkdownTagRegistry,
} from './markdownTagsTokenizer';

const LEADING_LINE_ENDING = /^[ \t]*(?:\r\n|\r|\n)/;
const TRAILING_LINE_ENDING = /(?:\r\n|\r|\n)[ \t]*$/;

export const createSourceIndex = (source: string) => {
  const lineStarts = [0];
  const lineEnds: number[] = [];

  for (let index = 0; index < source.length; index++) {
    if (source[index] === '\r') {
      lineEnds.push(index);
      if (source[index + 1] === '\n') index += 1;
      lineStarts.push(index + 1);
    } else if (source[index] === '\n') {
      lineEnds.push(index);
      lineStarts.push(index + 1);
    }
  }
  lineEnds.push(source.length);

  const lineOf = (offset: number) => {
    let low = 0;
    let high = lineStarts.length - 1;

    while (low < high) {
      const middle = Math.ceil((low + high) / 2);

      if ((lineStarts[middle] ?? 0) <= offset) low = middle;
      else high = middle - 1;
    }

    return low;
  };

  return {
    lineEnd: (line: number) => lineEnds[line - 1] ?? source.length,
    lineStart: (line: number) => lineStarts[line - 1] ?? source.length,
    pointAt: (offset: number): Point => {
      const line = lineOf(offset);

      return {
        column: offset - (lineStarts[line] ?? 0) + 1,
        line: line + 1,
        offset,
      };
    },
  };
};

export type SourceIndex = ReturnType<typeof createSourceIndex>;

// Legacy MDX output indents children two spaces per nesting level, so depth-2
// content reaches CommonMark's indented-code threshold. Dialect law: the body
// of a registered block element admits fenced code only; an indented code
// block directly inside one is Markdown.
const isIndentedCode = (node: TagTreeNode, source: string) =>
  node.type === 'code' &&
  node.position?.start.offset !== undefined &&
  !/^[ \t]{0,3}(?:`{3}|~{3})/.test(source.slice(node.position.start.offset));

const stripIndent = (text: string) => {
  let column = 0;
  let index = 0;

  while (index < text.length && column < 4) {
    if (text[index] === ' ') column += 1;
    else if (text[index] === '\t') column += 4 - (column % 4);
    else break;
    index += 1;
  }

  return index;
};

export const rereadLegacyIndentation = (
  tree: TagTreeNode,
  source: string,
  index: SourceIndex,
  parse: (text: string) => Root,
  tags: MarkdownTagRegistry
) => {
  const reread = (code: TagTreeNode): TagTreeNode[] => {
    if (!code.position) return [code];
    const { end, start } = code.position;
    const prefix = start.column - 1;
    const lines: Array<{ removed: number; start: number }> = [];
    const texts: string[] = [];

    for (let { line } = start; line <= end.line; line += 1) {
      const lineStart = index.lineStart(line);
      const rest = source.slice(lineStart + prefix, index.lineEnd(line));
      const removed = prefix + stripIndent(rest);

      lines.push({ removed, start: lineStart });
      texts.push(source.slice(lineStart + removed, index.lineEnd(line)));
    }

    const fragmentSource = texts.join('\n');
    const fragment = parse(fragmentSource) as unknown as TagTreeNode;
    const fragmentIndex = createSourceIndex(fragmentSource);

    rereadLegacyIndentation(
      fragment,
      fragmentSource,
      fragmentIndex,
      parse,
      tags
    );
    normalizeBlocks(fragment, tags, fragmentSource, fragmentIndex);

    const remapPoint = (point: Point): Point => {
      const local = fragmentIndex.pointAt(point.offset ?? 0);
      const origin = lines[local.line - 1] ?? { removed: prefix, start: 0 };

      return index.pointAt(origin.start + origin.removed + local.column - 1);
    };
    const remap = (node: TagTreeNode) => {
      if (node.position) {
        node.position = {
          end: remapPoint(node.position.end),
          start: remapPoint(node.position.start),
        };
      }
      const tagData = node.data?.markdownTag;

      if (tagData) {
        tagData.open = {
          end: remapPoint(tagData.open.end),
          start: remapPoint(tagData.open.start),
        };
        if (tagData.close) {
          tagData.close = {
            end: remapPoint(tagData.close.end),
            start: remapPoint(tagData.close.start),
          };
        }
      }
      node.children?.forEach(remap);
    };
    const children = fragment.children ?? [];

    children.forEach(remap);

    return children;
  };

  const visit = (node: TagTreeNode) => {
    if (!node.children) return;
    if (node.type === 'mdxJsxFlowElement') {
      node.children = node.children.flatMap((child) =>
        isIndentedCode(child, source) ? reread(child) : [child]
      );
    }
    node.children.forEach(visit);
  };

  visit(tree);
};

// A line holding only a registered block element is a block, even inside a
// paragraph (`<summary>Title</summary>` followed by body text). A block tag
// anywhere else in phrasing is literal source, never a block in a paragraph.
export const normalizeBlocks = (
  tree: TagTreeNode,
  tags: MarkdownTagRegistry,
  source: string,
  index: SourceIndex
) => {
  const isBlockElement = (node: TagTreeNode | undefined) =>
    node?.type === 'mdxJsxTextElement' &&
    tags.get((node as unknown as MarkdownTagElement).name ?? '') === 'block';

  const nodeSource = (node: TagTreeNode): string => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;

    return typeof start === 'number' && typeof end === 'number'
      ? source.slice(start, end)
      : (node.value ?? '');
  };

  const isWhitespaceText = (node: TagTreeNode) =>
    node.type === 'text' && nodeSource(node).trim() === '';

  const hasEdgeLineEnding = (
    node: TagTreeNode | undefined,
    side: 'end' | 'start'
  ) =>
    node?.type === 'text' &&
    (side === 'start' ? LEADING_LINE_ENDING : TRAILING_LINE_ENDING).test(
      nodeSource(node)
    );

  const trimText = (
    node: TagTreeNode,
    side: 'end' | 'start'
  ): TagTreeNode | null => {
    if (node.type !== 'text') return node;
    const text = node.value ?? '';
    const pattern =
      side === 'start' ? LEADING_LINE_ENDING : TRAILING_LINE_ENDING;
    const match = pattern.exec(nodeSource(node));

    if (!match) return node;
    const matched = match[0];
    const normalized = matched.replaceAll(/\r\n?/g, '\n');
    const matchesEdge = (candidate: string) =>
      side === 'start' ? text.startsWith(candidate) : text.endsWith(candidate);
    const textLength = matchesEdge(matched)
      ? matched.length
      : matchesEdge(normalized)
        ? normalized.length
        : 0;

    if (textLength === 0) return node;
    const value =
      side === 'start'
        ? text.slice(textLength)
        : text.slice(0, text.length - textLength);

    if (!value) return null;
    const trimmed: TagTreeNode = node.position
      ? {
          ...node,
          position:
            side === 'start'
              ? {
                  end: node.position.end,
                  start: index.pointAt(
                    (node.position.start.offset ?? 0) + matched.length
                  ),
                }
              : {
                  end: index.pointAt(
                    (node.position.end.offset ?? 0) - matched.length
                  ),
                  start: node.position.start,
                },
          value,
        }
      : { ...node, value };

    preserveCharacterReferenceMeta(
      node as unknown as MdText,
      trimmed as unknown as MdText
    );

    return trimmed;
  };

  const toFlow = (element: TagTreeNode): TagTreeNode => ({
    ...element,
    children:
      (element.children?.length ?? 0) > 0
        ? [
            {
              children: element.children,
              position: element.position,
              type: 'paragraph',
            },
          ]
        : [],
    type: 'mdxJsxFlowElement',
  });

  const splitParagraph = (paragraph: TagTreeNode): TagTreeNode[] => {
    const kids = paragraph.children ?? [];

    if (!kids.some(isBlockElement)) return [paragraph];

    const startsLine = (at: number) =>
      at === 0 ||
      hasEdgeLineEnding(kids[at - 1], 'end') ||
      kids.slice(0, at).every(isWhitespaceText);
    const endsLine = (at: number) =>
      at === kids.length - 1 ||
      hasEdgeLineEnding(kids[at + 1], 'start') ||
      kids.slice(at + 1).every(isWhitespaceText);

    const result: TagTreeNode[] = [];
    let buffer: TagTreeNode[] = [];
    let dropLeading = false;
    const flush = () => {
      const tail = buffer.at(-1);

      if (tail) {
        const last = trimText(tail, 'end');

        buffer = last ? [...buffer.slice(0, -1), last] : buffer.slice(0, -1);
      }
      const first = buffer[0]?.position;
      const final = buffer.at(-1)?.position;

      if (buffer.some((child) => !isWhitespaceText(child))) {
        result.push({
          children: buffer,
          position:
            first && final ? { end: final.end, start: first.start } : undefined,
          type: 'paragraph',
        });
      }
      buffer = [];
    };

    kids.forEach((child, at) => {
      if (isBlockElement(child) && startsLine(at) && endsLine(at)) {
        flush();
        result.push(toFlow(child));
        dropLeading = true;

        return;
      }
      const kept = dropLeading ? trimText(child, 'start') : child;

      dropLeading = false;
      if (kept) buffer.push(kept);
    });
    flush();

    return result;
  };

  const demote = (node: TagTreeNode) => {
    if (!node.children) return;
    node.children = node.children.flatMap((child) => {
      if (
        node.type === 'tableCell' &&
        isBlockElement(child) &&
        child.children?.length === 0
      ) {
        return [child];
      }
      demote(child);
      const tag = child.data?.markdownTag;

      if (!isBlockElement(child) || !tag) return [child];
      const open: TagTreeNode = {
        data: { markdownTagRepair: 'misplaced' },
        position: tag.open,
        type: 'html',
        value: tag.raw,
      };
      const close: TagTreeNode[] = !tag.close
        ? []
        : [
            {
              data: {
                markdownTagClose: true,
                markdownTagRepair: 'misplaced',
              },
              position: tag.close,
              type: 'html',
              value: `</${(child as unknown as MarkdownTagElement).name}>`,
            },
          ];

      return [open, ...(child.children ?? []), ...close];
    });
  };

  const visit = (node: TagTreeNode) => {
    if (!node.children) return;
    node.children = node.children.flatMap((child) =>
      child.type === 'paragraph' ? splitParagraph(child) : [child]
    );
    for (const child of node.children) {
      if (
        child.type === 'paragraph' ||
        child.type === 'heading' ||
        child.type === 'tableCell'
      ) {
        demote(child);
      } else {
        visit(child);
      }
    }
  };

  visit(tree);
};

export const markUnclosedAtEnd = (tree: TagTreeNode, source: string) => {
  const end = source.trimEnd().length;
  const visit = (node: TagTreeNode) => {
    const tag = node.data?.markdownTag;

    if (tag?.repair === 'unclosed' && (node.position?.end.offset ?? 0) >= end) {
      tag.atEnd = true;
    }
    node.children?.forEach(visit);
  };

  visit(tree);
};
