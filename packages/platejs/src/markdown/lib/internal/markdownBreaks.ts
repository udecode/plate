import type {
  Html,
  Nodes,
  Paragraph,
  PhrasingContent,
  Text as MdText,
} from 'mdast';

import type { Descendant, Element } from '../../../core';
import { ElementApi, TextApi } from '../../../core';
import type { MdRootContent } from '../mdast';
import type { DeserializeMdContext, MdMarks } from '../types';

export const BR_TAG = /<br\s*\/?>/gi;
export const ONLY_BR_TAGS = /^(?:\s*<br\s*\/?>)+\s*$/i;
export const SINGLE_BR_TAG = /^<br\s*\/?>$/i;

// The writer prints it between two blocks its join keeps apart.
export const WRITER_SEPARATOR = '<!---->';
export const WRITTEN_BREAK_HTML = '<br />';
export const TRAILING_BREAK_HTML = '\n<br />';

/**
 * The first break of a paragraph that holds only hard breaks. `<br />` alone
 * on a paragraph's first line opens an HTML block, which reads back as an
 * empty paragraph; the comment after it keeps the line a paragraph and drops
 * on import.
 */
export const LONE_BREAK_HTML = `${WRITTEN_BREAK_HTML}${WRITER_SEPARATOR}`;

/** Markdown drops an empty paragraph, so the writer gives it this text. */
export const EMPTY_PARAGRAPH_TEXT = '\u200B';
export const LITERAL_EMPTY_PARAGRAPH_HTML = '&#x200B;';
export const LITERAL_CARRIAGE_RETURN_HTML = '&#xD;';

const characterReferenceLengths = new WeakMap<MdText, number>();
const literalEmptyParagraphMarkers = new WeakSet<MdText>();

export const markCharacterReferenceLength = (
  node: MdText,
  length: number
): void => {
  characterReferenceLengths.set(node, length);
  if (node.value.includes(EMPTY_PARAGRAPH_TEXT)) {
    literalEmptyParagraphMarkers.add(node);
  }
};

export const preserveCharacterReferenceMeta = (
  from: MdText,
  to: MdText
): void => {
  if (literalEmptyParagraphMarkers.has(from)) {
    literalEmptyParagraphMarkers.add(to);
  }
};

export const isSingleBrHtml = (node: MdRootContent): node is Html =>
  node.type === 'html' && SINGLE_BR_TAG.test(node.value);

export const isOnlyBrHtml = (value: string): boolean =>
  ONLY_BR_TAGS.test(value);

export const decodeBrHtml = (value: string): string =>
  value.replace(BR_TAG, '\n');

export const encodeLiteralText = (
  value: string,
  options: Readonly<{ allowEmptyParagraphMarker?: boolean }> = {}
): PhrasingContent[] => {
  const escapeEmptyMarker =
    !options.allowEmptyParagraphMarker && value.trim() === EMPTY_PARAGRAPH_TEXT;
  const hasCarriageReturn = value.includes('\r');

  if (!escapeEmptyMarker && !hasCarriageReturn) {
    return [{ type: 'text', value }];
  }

  return value
    .split(escapeEmptyMarker ? /(\r|\u200B)/ : /(\r)/)
    .filter(Boolean)
    .map((part): PhrasingContent => {
      if (part === '\r') {
        return { type: 'html', value: LITERAL_CARRIAGE_RETURN_HTML };
      }
      if (escapeEmptyMarker && part === EMPTY_PARAGRAPH_TEXT) {
        return { type: 'html', value: LITERAL_EMPTY_PARAGRAPH_HTML };
      }

      return { type: 'text', value: part };
    });
};

const stripEmptyParagraphMarkerNode = (
  node: PhrasingContent
): PhrasingContent => {
  if (node.type === 'text') {
    return node.value === EMPTY_PARAGRAPH_TEXT &&
      !literalEmptyParagraphMarkers.has(node)
      ? { ...node, value: '' }
      : node;
  }
  if (
    node.type === 'delete' ||
    node.type === 'emphasis' ||
    node.type === 'mdxJsxTextElement' ||
    node.type === 'strong'
  ) {
    const children = node.children.map(stripEmptyParagraphMarkerNode);

    return children.some((child, index) => child !== node.children[index])
      ? { ...node, children }
      : node;
  }

  return node;
};

/**
 * Replace unescaped writer-inserted `\u200B` empty-paragraph placeholders with
 * empty text while preserving `&#x200B;` character references as literal text.
 */
export const stripEmptyParagraphMarkers = (
  children: readonly PhrasingContent[]
): PhrasingContent[] => children.map(stripEmptyParagraphMarkerNode);

export const withoutLoneBreakSeparators = (
  children: Paragraph['children']
): Paragraph['children'] =>
  children.filter((child, index) => {
    const previous = children[index - 1];

    return !(
      child.type === 'html' &&
      child.value === WRITER_SEPARATOR &&
      previous?.type === 'html' &&
      previous.value === WRITTEN_BREAK_HTML
    );
  });

export const withoutTrailingBreakMarkup = (
  children: Paragraph['children']
): Paragraph['children'] => {
  const last = children.at(-1);
  const previous = children.at(-2);

  if (last?.type !== 'html' || !ONLY_BR_TAGS.test(last.value) || !previous) {
    return children;
  }
  // After an image, the `<br>` would only open an empty paragraph, with or
  // without a line ending between them.
  if (previous.type === 'image') return children.slice(0, -1);
  if (
    previous.type === 'text' &&
    previous.value === '\n' &&
    children.at(-3)?.type === 'image'
  ) {
    return children.slice(0, -2);
  }
  // The writer keeps a trailing line break as a line ending plus `<br />`:
  // the line ending is not content, the `<br>` is.
  if (previous.type === 'text' && previous.value.endsWith('\n')) {
    const trimmed: MdText = {
      ...previous,
      value: previous.value.slice(0, -1),
    };

    preserveCharacterReferenceMeta(previous, trimmed);

    return [...children.slice(0, -2), trimmed, last];
  }
  // After text ending in two spaces, that line ending reads as a hard break,
  // which the `<br>` repeats.
  if (previous.type === 'break') return [...children.slice(0, -2), last];

  return children;
};

const endsWithBr = (node: MdRootContent | null | undefined): boolean => {
  if (node && 'children' in node && node.children.length > 0) {
    return endsWithBr(node.children.at(-1));
  }

  return node?.type === 'html' && ONLY_BR_TAGS.test(node.value);
};

export const dropLineEndingAfterBr = (
  value: string,
  previousSibling: MdRootContent | null
): string =>
  endsWithBr(previousSibling) && value.startsWith('\n')
    ? value.slice(1)
    : value;

export const withUnmarkedLineEndings = (text: string, marks: MdMarks) =>
  text.includes('\n')
    ? text
        .split(/(\n)/)
        .filter(Boolean)
        .map((part) =>
          part === '\n' ? { text: part } : { ...marks, text: part }
        )
    : { ...marks, text };

export const encodeTrailingParagraphBreaks = (
  children: MdRootContent[]
): void => {
  if (children.at(-1)?.type !== 'break') return;
  let index = children.length - 2;

  for (; index >= 0 && children[index].type === 'break'; index -= 1) {
    children[index] = { type: 'html', value: WRITTEN_BREAK_HTML };
  }
  children[children.length - 1] = {
    type: 'html',
    value: TRAILING_BREAK_HTML,
  };
  if (index < 0) children[0] = { type: 'html', value: LONE_BREAK_HTML };
};

export const startsWithLineBreak = (
  node: PhrasingContent | undefined
): boolean => {
  if (!node) return false;
  if (node.type === 'break') return true;
  if (node.type === 'html') return node.value === TRAILING_BREAK_HTML;
  if (node.type === 'text' || node.type === 'inlineCode') {
    return node.value.startsWith('\n');
  }

  return 'children' in node && startsWithLineBreak(node.children[0]);
};

const isBlockElement = (
  node: Descendant | undefined,
  options: DeserializeMdContext
) =>
  ElementApi.isElement(node) &&
  options.isBlock(node) &&
  !options.isInline(node);

const isLineBreakLeaf = (node: Descendant | undefined): boolean =>
  TextApi.isText(node) && node.text === '\n';

/**
 * Drop only the `<br/>` separator(s) the writer inserts next to block elements
 * in a table cell. Between two blocks, 1 `<br/>` separates them, 2 `<br/>`
 * keeps 1 content break, and 3+ `<br/>` drops the 2 surrounding separators so
 * content breaks round-trip.
 */
export const withoutSeparatorBreaks = (
  children: readonly Descendant[],
  options: DeserializeMdContext
): Descendant[] => {
  const kept: Descendant[] = [];

  for (let index = 0; index < children.length;) {
    if (!isLineBreakLeaf(children[index])) {
      kept.push(children[index]);
      index += 1;
      continue;
    }

    const start = index;

    while (index < children.length && isLineBreakLeaf(children[index])) {
      index += 1;
    }

    const count = index - start;
    const leftBlock = isBlockElement(children[start - 1], options);
    const rightBlock = isBlockElement(children[index], options);
    const drop =
      leftBlock && rightBlock
        ? count === 2
          ? 1
          : Math.min(count, 2)
        : leftBlock || rightBlock
          ? 1
          : 0;

    for (let keep = start + drop; keep < index; keep += 1) {
      kept.push(children[keep]);
    }
  }

  return kept;
};

/**
 * Normalize physical CR/CRLF line endings to LF while preserving `\r` produced
 * by HTML character references such as `&#13;` and `&#xD;`.
 */
export const normalizeMarkdownLineEndings = (node: Nodes): void => {
  if (node.type === 'text') {
    const preserved = characterReferenceLengths.get(node) ?? 0;

    node.value =
      preserved > 0
        ? node.value.slice(0, preserved) +
          node.value.slice(preserved).replaceAll(/\r\n?/g, '\n')
        : node.value.replaceAll(/\r\n?/g, '\n');

    return;
  }
  if ('value' in node) node.value = node.value.replaceAll(/\r\n?/g, '\n');
  if ('alt' in node && node.alt) {
    node.alt = node.alt.replaceAll(/\r\n?/g, '\n');
  }
  if ('title' in node && node.title) {
    node.title = node.title.replaceAll(/\r\n?/g, '\n');
  }
  if ('children' in node) node.children.forEach(normalizeMarkdownLineEndings);
  // mdast-util-gfm-task-list-item drops the first character of the item's
  // text, expecting the space after `[ ]`. When nothing but spaces follows
  // `[ ]` on its line, that character is a CRLF's CR, so its LF stays.
  if (node.type === 'listItem' && typeof node.checked === 'boolean') {
    const paragraph = node.children.find(
      (child): child is Paragraph => child.type === 'paragraph'
    );
    const head = paragraph?.children[0];

    if (head?.type === 'text' && head.value.startsWith('\n')) {
      head.value = head.value.slice(1);
      if (!head.value) paragraph?.children.shift();
    }
  }
};

export const createEmptyParagraphPlaceholder = (
  node: Element,
  preserveEmptyParagraphs: boolean | undefined
) => {
  const [only] = node.children;

  return node.children.length === 1 &&
    TextApi.isText(only) &&
    only.text === '' &&
    preserveEmptyParagraphs !== false
    ? {
        only,
        placeholder: { ...only, text: EMPTY_PARAGRAPH_TEXT },
      }
    : undefined;
};
