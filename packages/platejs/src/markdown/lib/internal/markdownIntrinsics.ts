import type { Processor, Plugin as UnifiedPlugin } from 'unified';

import {
  type Descendant,
  type ElementNode,
  isElementNode,
} from '../../../core';
import { convertChildrenDeserialize } from '../deserializer/convertChildrenDeserialize';
import type {
  Html,
  Nodes,
  Paragraph,
  Parent,
  Point,
  Root,
  RootContent as MdRootContent,
  Text as MdText,
} from '../mdast';
import { convertNodesSerialize } from '../serializer/convertNodesSerialize';
import type { MarkdownMarks as MdMarks } from '../types';
import type {
  DeserializeMdContext,
  SerializeMdContext,
} from './conversionTypes';
import {
  createEmptyParagraphPlaceholder,
  decodeBrHtml,
  dropLineEndingAfterBr,
  encodeTrailingParagraphBreaks,
  isOnlyBrHtml,
  markCharacterReferenceLength,
  normalizeMarkdownLineEndings,
  preserveCharacterReferenceMeta,
  stripEmptyParagraphMarkers,
  withoutLoneBreakSeparators,
  withoutTrailingBreakMarkup,
  withUnmarkedLineEndings,
} from './markdownBreaks';
import { copyEscapedTextSpans, recordEscapedTextSpan } from './markdownEscapes';
import type { MarkdownSchemaView } from './markdownHost';
import { getMarkdownParagraphType } from './markdownParagraph';
import { getMarkdownTagRepair } from './markdownTags';

// A run of whole comments, each closed by its own first `-->`, with only HTML
// whitespace between them, so no text or tag between two comments drops.
const HTML_COMMENT =
  /^[\t\n\f\r ]*(?:<!--(?!-?>)(?:(?!--!?>)[\s\S])*-->[\t\n\f\r ]*)+$/;
const TAG_NAME = /^<\/?([A-Za-z][\w-]*)/;

// Flow containers whose direct `html` children decode as their own paragraph
// instead of merging into neighboring text.
const FLOW_CONTAINERS: ReadonlySet<string> = new Set([
  'blockquote',
  'list',
  'listItem',
]);

const isBlockWrapper = (node: Readonly<{ name?: unknown; type: string }>) =>
  node.type === 'mdxJsxFlowElement' && node.name === 'block';

export const findMarkdownFlowHtmlBlocks = (tree: Root): Set<Html> => {
  const blocks = new Set<Html>();
  const visit = (parent: MdParent, split: boolean) => {
    for (const child of parent.children) {
      if (child.type === 'html') {
        if (split) blocks.add(child);
      } else if (isBlockWrapper(child)) {
        visit(child as MdParent, split);
      } else if ('children' in child) {
        visit(child, split && FLOW_CONTAINERS.has(child.type));
      }
    }
  };

  visit(tree, true);

  return blocks;
};

/**
 * Language-level decoders every editor needs, even without feature plugins.
 * They run after every feature mapping on the same MDAST kind has declined.
 */
export const markdownIntrinsicDecoders = {
  break: () => ({ text: '\n' }),
  // Under CommonMark, raw HTML is ordinary input: account for it.
  html: (node: Html, marks: MdMarks, options: DeserializeMdContext) => {
    const value = node.value || '';
    const repair = getMarkdownTagRepair(node);

    if (repair) {
      if (repair.reported) {
        options.report({
          code: 'markdown-tag-repair',
          impact: 'lossless',
          message: `Markdown tag ${value} is ${repair.repair} and was kept as text.`,
          reason: repair.repair,
          severity: 'warning',
          source: options.sourceLocation(node),
          tag: TAG_NAME.exec(value)?.[1] ?? value,
        });
      }

      return { ...marks, text: value };
    }
    if (isOnlyBrHtml(value)) {
      return { text: decodeBrHtml(value) };
    }
    if (HTML_COMMENT.test(value)) {
      options.report({
        action: 'dropped',
        code: 'markdown-unsupported-node',
        impact: 'lossless',
        message: 'Markdown HTML comment was omitted.',
        nodeType: 'html',
        owner: 'markdown',
        phase: 'parse',
        severity: 'warning',
        source: options.sourceLocation(node),
      });

      return [];
    }
    // The dialect reads raw HTML as text, so every character is kept.
    options.report({
      action: 'replaced',
      code: 'markdown-unsupported-node',
      impact: 'lossless',
      message:
        'Markdown raw HTML has no installed mapping and was kept as text.',
      nodeType: 'html',
      owner: 'markdown',
      phase: 'parse',
      severity: 'warning',
      source: options.sourceLocation(node),
    });

    const text = { ...marks, text: value };

    return options.flowHtmlBlocks?.has(node)
      ? { children: [text], type: getMarkdownParagraphType(options.registry) }
      : text;
  },
  paragraph: (
    node: Paragraph,
    marks: MdMarks,
    options: DeserializeMdContext
  ) => {
    const paragraphType = getMarkdownParagraphType(options.registry);
    const children = convertChildrenDeserialize(
      options.textWire === false
        ? node.children
        : stripEmptyParagraphMarkers(
            withoutTrailingBreakMarkup(
              withoutLoneBreakSeparators(node.children)
            )
          ),
      marks,
      options
    );
    const elements: Descendant[] = [];
    let inlineNodes: Descendant[] = [];
    const flushInlineNodes = () => {
      if (inlineNodes.length === 0) return;

      elements.push({ children: inlineNodes, type: paragraphType });
      inlineNodes = [];
    };

    children.forEach((child) => {
      if (
        isElementNode(child) &&
        options.isBlock(child) &&
        !options.isInline(child)
      ) {
        flushInlineNodes();
        elements.push(child);
      } else {
        inlineNodes.push(child);
      }
    });

    flushInlineNodes();

    return elements.length === 1 ? elements[0] : elements;
  },
  text: (
    node: MdText,
    marks: MdMarks,
    _options: DeserializeMdContext,
    previousSibling: MdRootContent | null
  ) =>
    withUnmarkedLineEndings(
      dropLineEndingAfterBr(node.value, previousSibling),
      marks
    ),
};

export const getMarkdownParagraphLanding = (
  schema: MarkdownSchemaView,
  index: number
): ElementNode | null => {
  const block = schema.createDefaultChild({ at: [index] });

  if (!isElementNode(block)) return null;

  const facts = schema.element(block.type);

  return facts?.content?.allowsText && !facts.behavior.void ? block : null;
};

type MdParent = { children: Parent['children']; type: string };

const escapedTexts = new WeakSet<MdText>();

const pushText = (
  stack: Nodes[],
  token: { start: Point },
  markEscaped: boolean
) => {
  const { column, line, offset } = token.start;
  const node: MdText = {
    position: {
      end: { column, line, offset },
      start: { column, line, offset },
    },
    type: 'text',
    value: '',
  };

  if (markEscaped) escapedTexts.add(node);
  ((stack.at(-1) as Parent).children as Nodes[]).push(node);
  stack.push(node);
};

const startEscapedText = function (
  this: { stack: Nodes[] },
  token: { start: Point }
) {
  pushText(this.stack, token, true);
};

const endCharacterReferenceText = function (
  this: { stack: Nodes[] },
  token: { end: Point }
) {
  const tail = this.stack.pop() as MdText;

  if (tail.position) {
    const { column, line, offset } = token.end;

    tail.position.end = { column, line, offset };
  }
  markCharacterReferenceLength(tail, tail.value.length);
};

const startDataAfterEscape = function (
  this: { stack: Nodes[] },
  token: { start: Point }
) {
  const parent = this.stack.at(-1) as Parent;
  const tail = parent.children.at(-1);

  if (tail?.type === 'text' && !escapedTexts.has(tail)) {
    this.stack.push(tail);

    return;
  }
  pushText(this.stack, token, false);
};

export const joinMarkdownTexts = (parent: MdParent) => {
  const children: Parent['children'] = [];

  for (const child of parent.children) {
    const last = children.at(-1);

    if (last?.type === 'text' && child.type === 'text') {
      const offset = last.value.length;

      last.value += child.value;
      if (escapedTexts.has(child)) {
        recordEscapedTextSpan(last, offset, last.value.length);
      } else {
        copyEscapedTextSpans(child, last, offset);
      }
      preserveCharacterReferenceMeta(child, last);
      last.position =
        last.position && child.position
          ? { end: child.position.end, start: last.position.start }
          : undefined;
      continue;
    }
    if (child.type === 'text' && escapedTexts.has(child)) {
      recordEscapedTextSpan(child, 0, child.value.length);
    }
    if ('children' in child) joinMarkdownTexts(child);
    (children as Nodes[]).push(child);
  }
  parent.children = children;
};

/**
 * Remark plugin that starts a text node at each backslash escape and
 * character reference while the source parses. Paired with
 * `remarkJoinEscapedTexts` after remark plugins so autolinks and emoji
 * shortcodes never match across an escaped character.
 */
export const remarkSeparateEscapes: UnifiedPlugin<[], Root> = function (
  this: Processor
) {
  const data = this.data() as { fromMarkdownExtensions?: unknown[] };

  (data.fromMarkdownExtensions ??= []).push({
    enter: {
      characterEscape: startEscapedText,
      characterReference: startEscapedText,
      data: startDataAfterEscape,
    },
    exit: {
      characterReference: endCharacterReferenceText,
    },
  });
};

export const remarkJoinEscapedTexts: UnifiedPlugin<[], Root> =
  () => (tree, file) => {
    const source = String(file.value);

    if (source.includes('\r')) normalizeMarkdownLineEndings(tree);
    if (/[&\\]/.test(source)) joinMarkdownTexts(tree);
  };

/**
 * Encode the paragraph type when no feature mapping claims it. Newlines in text
 * become hard breaks; a trailing one is kept as `<br />` because Markdown drops
 * a hard break at the end of a paragraph.
 */
export const encodeMarkdownParagraph = (
  node: ElementNode,
  options: SerializeMdContext
): Paragraph => {
  const textWire = options.textWire !== false;
  const empty = textWire
    ? createEmptyParagraphPlaceholder(node, options.preserveEmptyParagraphs)
    : undefined;
  const children = convertNodesSerialize(
    empty ? [empty.placeholder] : node.children,
    empty
      ? {
          ...options,
          emptyParagraphPlaceholder: empty.placeholder,
          modelLocation: (child) =>
            options.modelLocation(
              child === empty.placeholder ? empty.only : child
            ),
        }
      : options,
    { hardBreaks: true }
  );

  if (textWire) encodeTrailingParagraphBreaks(children);

  return { children: children as Paragraph['children'], type: 'paragraph' };
};
