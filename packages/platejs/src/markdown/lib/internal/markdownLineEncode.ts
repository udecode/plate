import type {
  Html,
  InlineCode,
  List,
  ListItem,
  PhrasingContent,
  RootContent as MdRootContent,
  Text,
} from '../mdast';
import { isMdPhrasingContent } from '../serializer/mdastContent';
import {
  LONE_BREAK_HTML,
  startsWithLineBreak,
  TRAILING_BREAK_HTML,
} from './markdownBreaks';
import { isGfmAlertText } from './markdownEscapes';
import { escapeTexPipes } from './markdownLineTex';
import type { MarkdownEncodeContext } from './markdownNodeMapping';

type LineWriter = Readonly<{
  report: MarkdownEncodeContext['report'];
  textWire: boolean;
}>;

type LineSegment = Readonly<{
  kind: 'block' | 'list' | 'text';
  phrasing: PhrasingContent[];
}>;

const LINE_ENDING = /\r\n|\r|\n/;
const LINE_ENDINGS = /\r\n|\r|\n/g;

const html = (value: string): Html => ({ type: 'html', value });

const reportReplaced = (line: LineWriter, message: string, nodeType: string) =>
  line.report({
    action: 'replaced',
    kind: 'property',
    message: `Markdown writes this content on one line; ${message}`,
    nodeType,
  });

const splitOnLineBreaks = (
  node: InlineCode | Text,
  pattern: RegExp,
  separator: PhrasingContent
): PhrasingContent[] => {
  if (!pattern.test(node.value)) return [node];

  return node.value
    .split(pattern)
    .flatMap((part, index): PhrasingContent[] => [
      ...(index > 0 ? [separator] : []),
      ...(part ? [{ ...node, value: part }] : []),
    ]);
};

/**
 * `beforeBreak` means the last child ends right before a line break.
 * A CRLF split across text leaves can leave `\r` before a break.
 */
const lowerPhrasing = (
  children: readonly PhrasingContent[],
  line: LineWriter,
  beforeBreak = false
): PhrasingContent[] =>
  children.flatMap((child, childIndex): PhrasingContent[] => {
    const endsBeforeBreak =
      childIndex === children.length - 1
        ? beforeBreak
        : startsWithLineBreak(children[childIndex + 1]);

    switch (child.type) {
      case 'break': {
        return [line.textWire ? html('<br/>') : child];
      }
      case 'text':
      case 'inlineCode': {
        if (!line.textWire) {
          const { value } = child;

          if (!value) return [];
          if (child.type === 'inlineCode') return [{ ...child, value }];

          return splitOnLineBreaks({ ...child, value }, /\r?\n/, {
            type: 'break',
          });
        }
        const value = endsBeforeBreak
          ? child.value.replace(/\r$/, '')
          : child.value;

        if (!value) return [];
        // mdast-util-gfm-table escapes `|` in code but not a backslash before
        // it, so `\|` would end the cell; as text it keeps every character.
        const asText = child.type === 'inlineCode' && value.includes('\\|');

        if (asText) {
          reportReplaced(
            line,
            'inline code holding "\\|" became text.',
            'inlineCode'
          );
        }

        const node = asText
          ? { type: 'text' as const, value }
          : { ...child, value };

        return splitOnLineBreaks(node, LINE_ENDING, html('<br/>'));
      }
      case 'inlineMath': {
        if (!line.textWire) return [child];
        let { value } = child;

        if (LINE_ENDING.test(value)) {
          value = value.replace(LINE_ENDINGS, ' ');
          reportReplaced(
            line,
            'line endings in inline math became spaces.',
            'inlineMath'
          );
        }
        if (!value.includes('|')) return [{ ...child, value }];

        const escaped = escapeTexPipes(value);

        if (escaped === null) {
          reportReplaced(
            line,
            'inline math holding "|" became text.',
            'inlineMath'
          );

          return [{ type: 'text', value }];
        }
        reportReplaced(line, '"|" in inline math was rewritten.', 'inlineMath');

        return [{ ...child, value: escaped }];
      }
      case 'html': {
        if (!line.textWire) return [child];
        // A cell is one line, so its break needs neither the line ending nor
        // the comment a paragraph writes after `<br />`.
        if (
          child.value === TRAILING_BREAK_HTML ||
          child.value === LONE_BREAK_HTML
        ) {
          return [html('<br />')];
        }

        const value = child.value.replace(LINE_ENDINGS, ' ');

        if (value !== child.value) {
          reportReplaced(
            line,
            'line endings in raw HTML became spaces.',
            'html'
          );
        }
        if (!value.includes('|')) return [{ ...child, value }];
        reportReplaced(line, '"|" in raw HTML became "&#124;".', 'html');

        return [{ ...child, value: value.replaceAll('|', '&#124;') }];
      }
      case 'link': {
        return [
          {
            ...child,
            children: lowerPhrasing(child.children, line, endsBeforeBreak),
          },
        ];
      }
      case 'delete':
      case 'emphasis':
      case 'mdxJsxTextElement':
      case 'strong': {
        const content = lowerPhrasing(child.children, line, endsBeforeBreak);

        // A wrapper emptied by the `\r` strip would write bare markup.
        if (content.length === 0 && child.children.length > 0) return [];

        return [{ ...child, children: content }];
      }
      case 'wikilink': {
        return [child];
      }
      default: {
        return [child];
      }
    }
  });

const lowerList = (list: List, line: LineWriter): PhrasingContent[] => [
  html(
    list.ordered
      ? list.start != null && list.start !== 1
        ? `<ol start="${list.start}">`
        : '<ol>'
      : '<ul>'
  ),
  ...list.children.flatMap((item) =>
    lowerItem(item, list.ordered === true, line)
  ),
  html(list.ordered ? '</ol>' : '</ul>'),
];

const joinLineSegments = (
  segments: readonly LineSegment[],
  line: LineWriter
): PhrasingContent[] => {
  const effectiveSegments =
    !line.textWire && segments.length > 1
      ? segments.filter((segment, index) => {
          if (segment.kind !== 'text' || segment.phrasing.length > 0) {
            return true;
          }
          const prev = segments[index - 1];
          const next = segments[index + 1];
          const bordersNonText =
            (prev !== undefined && prev.kind !== 'text') ||
            (next !== undefined && next.kind !== 'text');

          if (!bordersNonText) return true;
          line.report({
            action: 'dropped',
            message:
              'Markdown AST table cell cannot represent an empty paragraph beside a block or list; the empty paragraph was omitted.',
            nodeType: 'paragraph',
          });

          return false;
        })
      : segments;

  return effectiveSegments.flatMap((segment, index) => {
    const previous = effectiveSegments[index - 1];

    if (!previous || previous.kind === 'list' || segment.kind === 'list') {
      return segment.phrasing;
    }
    if (previous.kind === 'block' || segment.kind === 'block') {
      return [html('<br/>'), ...segment.phrasing];
    }
    line.report({
      action: 'unwrapped',
      kind: 'property',
      message:
        'Markdown writes this content on one line; block boundaries became <br/>.',
      nodeType: 'paragraph',
    });

    return [html('<br/>'), ...segment.phrasing];
  });
};

const lowerItem = (
  item: ListItem,
  ordered: boolean,
  line: LineWriter
): PhrasingContent[] => {
  const segments: LineSegment[] = [];
  let hasNestedList = false;

  for (const child of item.children) {
    if (child.type === 'list') {
      hasNestedList = true;
      segments.push({ kind: 'list', phrasing: lowerList(child, line) });
      continue;
    }
    if (hasNestedList) {
      // One-line `<li>` syntax puts nested lists last; content after a
      // nested list cannot read back inside the same item.
      line.report({
        action: 'dropped',
        message: `Markdown cannot write "${child.type}" inside a list on one line; it was omitted.`,
        nodeType: child.type,
      });
      continue;
    }
    segments.push(...lowerBlock(child, line));
  }

  return [
    html('<li>'),
    ...(!ordered && typeof item.checked === 'boolean'
      ? [
          html(
            item.checked
              ? '<input type="checkbox" checked disabled /> '
              : '<input type="checkbox" disabled /> '
          ),
        ]
      : []),
    ...joinLineSegments(segments, line),
    html('</li>'),
  ];
};

const lowerBlock = (block: MdRootContent, line: LineWriter): LineSegment[] => {
  const collapse = () =>
    line.report({
      action: 'unwrapped',
      kind: 'property',
      message: `Markdown writes this content on one line; a "${block.type}" lost its block formatting.`,
      nodeType: block.type,
    });

  switch (block.type) {
    case 'paragraph': {
      // The image mapping writes an image as a paragraph holding only it.
      const [only] = block.children;
      const phrasing = lowerPhrasing(block.children, line);

      if (phrasing.length === 0) {
        return line.textWire ? [] : [{ kind: 'text', phrasing: [] }];
      }

      return [
        {
          kind:
            block.children.length === 1 && only.type === 'image'
              ? 'block'
              : 'text',
          phrasing,
        },
      ];
    }
    case 'list': {
      return [{ kind: 'list', phrasing: lowerList(block, line) }];
    }
    case 'heading': {
      collapse();
      const phrasing = lowerPhrasing(block.children, line);

      return phrasing.length === 0 ? [] : [{ kind: 'text', phrasing }];
    }
    case 'blockquote': {
      collapse();

      return block.children.flatMap((child, index) => {
        if (
          index === 0 &&
          child.type === 'paragraph' &&
          (child.children[0]?.type === 'html' ||
            (child.children[0]?.type === 'text' &&
              isGfmAlertText(child.children[0]))) &&
          /^\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\n?$/.test(
            child.children[0].value
          )
        ) {
          const rest = child.children.slice(1);

          return rest.length === 0
            ? []
            : lowerBlock({ ...child, children: rest }, line);
        }

        return lowerBlock(child, line);
      });
    }
    case 'code':
    case 'math': {
      collapse();
      const phrasing = lowerPhrasing(
        [{ type: 'text', value: block.value }],
        line
      );

      return phrasing.length === 0 ? [] : [{ kind: 'text', phrasing }];
    }
    default: {
      if (block.type === 'mdxJsxFlowElement' && block.children.length === 0) {
        return [
          {
            kind: 'block',
            phrasing: lowerPhrasing(
              [{ ...block, children: [], type: 'mdxJsxTextElement' }],
              line
            ),
          },
        ];
      }
      if (isMdPhrasingContent(block)) {
        // An image reads back as its own block, so joining it with `<br/>`
        // loses nothing.
        return [
          {
            kind: block.type === 'image' ? 'block' : 'text',
            phrasing: lowerPhrasing([block], line),
          },
        ];
      }
      line.report({
        action: 'dropped',
        message: `Markdown cannot write "${block.type}" on one line; it was omitted.`,
        nodeType: block.type,
      });

      return [];
    }
  }
};

/**
 * The Markdown runtime owns one-line syntax, so a mapping for a one-line
 * container, such as a GFM table cell, never spells lists or breaks itself.
 */
export const encodeMarkdownLine = (
  blocks: readonly MdRootContent[],
  report: MarkdownEncodeContext['report'],
  textWire = true
): PhrasingContent[] => {
  const reported = new Set<string>();
  const line: LineWriter = {
    report: (diagnostic) => {
      if ('kind' in diagnostic && diagnostic.kind === 'property') {
        if (reported.has(diagnostic.message)) return;
        reported.add(diagnostic.message);
      }
      report(diagnostic);
    },
    textWire,
  };

  return joinLineSegments(
    blocks.flatMap((block) => lowerBlock(block, line)),
    line
  );
};
