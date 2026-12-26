import type { Processor, Plugin as UnifiedPlugin } from 'unified';

import type {
  MdxJsxAttribute,
  MdxJsxExpressionAttribute,
  MdxJsxFlowElement,
  MdxJsxTextElement,
  PhrasingContent,
  Root,
} from '../mdast';
import {
  createSourceIndex,
  markUnclosedAtEnd,
  normalizeBlocks,
  rereadLegacyIndentation,
} from './markdownTagsNormalize';
import { createFromMarkdown } from './markdownTagsPair';
import {
  createSyntax,
  escapeMarkdownTagAttribute,
  type MarkdownTagRegistry,
  tagSyntaxes,
} from './markdownTagsTokenizer';

export {
  escapeMarkdownTagAttribute,
  getMarkdownTagRepair,
  isMarkdownTagSyntax,
  MARKDOWN_TAG_NAME,
  type MarkdownTagElement,
  type MarkdownTagKind,
  type MarkdownTagRegistry,
} from './markdownTagsTokenizer';

type ToMarkdownState = {
  containerFlow: (node: unknown, info: unknown) => string;
  containerPhrasing: (node: unknown, info: unknown) => string;
  createTracker: (info: unknown) => {
    current: () => Record<string, unknown>;
    move: (value: string) => string;
  };
  enter: (construct: string) => () => void;
  handle: (
    node: unknown,
    parent: unknown,
    state: ToMarkdownState,
    info: unknown
  ) => string;
};

const serializeAttributes = (
  attributes: ReadonlyArray<MdxJsxAttribute | MdxJsxExpressionAttribute>
) =>
  attributes
    .map((attribute) => {
      if (attribute.type !== 'mdxJsxAttribute') return '';
      const { name, value } = attribute;

      if (value === null || value === undefined) return ` ${name}`;
      const text = typeof value === 'object' ? value.value : value;

      return ` ${name}="${escapeMarkdownTagAttribute(text)}"`;
    })
    .join('');

const countTagOpeners = (text: string) =>
  text.match(/<[!/?A-Za-z]/g)?.length ?? 0;

const countMarkupTagOpeners = (nodes: readonly PhrasingContent[]): number =>
  nodes.reduce((count, node) => {
    if (node.type === 'html') return count + countTagOpeners(node.value);
    const selfClosing = 'children' in node && node.children.length === 0;
    const own =
      node.type === 'mdxJsxTextElement'
        ? (selfClosing ? 1 : 2) +
          countTagOpeners(serializeAttributes(node.attributes))
        : 0;

    return (
      count +
      own +
      ('children' in node ? countMarkupTagOpeners(node.children) : 0)
    );
  }, 0);

// Blank lines around block children and no indentation, so nesting never
// reaches CommonMark's indented-code threshold. A block holding one
// single-line paragraph stays on one line (`<summary>Title</summary>`); the
// reader's line rule reads it back as a block. CommonMark reads a line that
// opens with a block tag name such as `summary` as raw HTML, where a
// backslash escapes nothing, so a line that prints a tag opener its raw HTML
// and inline tags do not hold takes the block form.
const toMarkdown = {
  handlers: {
    mdxJsxFlowElement(
      node: MdxJsxFlowElement,
      _parent: unknown,
      state: ToMarkdownState,
      info: unknown
    ) {
      const open = `<${node.name}${serializeAttributes(node.attributes)}`;

      if (node.children.length === 0) return `${open} />`;
      const exit = state.enter('mdxJsxFlowElement');
      const [only] = node.children;

      if (node.children.length === 1 && only?.type === 'paragraph') {
        const line = state.handle(only, node, state, {
          ...(info as object),
          after: '<',
          before: '>',
        });

        if (
          !line.includes('\n') &&
          countTagOpeners(line) === countMarkupTagOpeners(only.children)
        ) {
          exit();

          return `${open}>${line}</${node.name}>`;
        }
      }
      const body = state.containerFlow(node, info);

      exit();

      return `${open}>\n\n${body}\n\n</${node.name}>`;
    },
    mdxJsxTextElement(
      node: MdxJsxTextElement,
      _parent: unknown,
      state: ToMarkdownState,
      info: unknown
    ) {
      const open = `<${node.name}${serializeAttributes(node.attributes)}`;

      if (node.children.length === 0) return `${open} />`;
      const exit = state.enter('mdxJsxTextElement');
      const tracker = state.createTracker(info);

      tracker.move(`${open}>`);
      const body = state.containerPhrasing(node, {
        ...tracker.current(),
        after: '<',
        before: '>',
      });

      exit();

      return `${open}>${body}</${node.name}>`;
    },
  },
};

/**
 * Remark plugin installing registered Plate tags. The Markdown runtime
 * installs it with the registry compiled from feature mappings.
 */
export const remarkMarkdownTags: UnifiedPlugin<
  [Readonly<{ tags: MarkdownTagRegistry }>],
  Root
> = function (this: Processor, { tags }) {
  const data = this.data() as {
    fromMarkdownExtensions?: unknown[];
    micromarkExtensions?: unknown[];
    toMarkdownExtensions?: unknown[];
  };
  const syntax = createSyntax(tags);

  tagSyntaxes.add(syntax);
  (data.micromarkExtensions ??= []).push(syntax);
  (data.fromMarkdownExtensions ??= []).push(createFromMarkdown(tags));
  (data.toMarkdownExtensions ??= []).push(toMarkdown);

  return (tree, file) => {
    const source = String(file.value);
    const index = createSourceIndex(source);

    rereadLegacyIndentation(
      tree,
      source,
      index,
      (text) => this.parse(text) as Root,
      tags
    );
    normalizeBlocks(tree, tags, source, index);
    markUnclosedAtEnd(tree, source);
  };
};

/**
 * Serialize-side counterpart of `remarkMarkdownTags`: installs only the tag
 * writer, so parse-only normalization never rewrites encoder output.
 */
export const remarkMarkdownTagWriter: UnifiedPlugin<[], Root> = function (
  this: Processor
) {
  const data = this.data() as { toMarkdownExtensions?: unknown[] };

  (data.toMarkdownExtensions ??= []).push(toMarkdown);
};
