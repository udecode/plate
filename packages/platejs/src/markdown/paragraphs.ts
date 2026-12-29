import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type PluginFormatRegistry,
  type TextNode,
} from '../core';
import { MDX_COMMENT } from './compare';
import { convertChildrenDeserialize } from './decode';
import { convertNodesSerialize } from './encode';
import type {
  DeserializeMdContext,
  MarkdownConversionContext,
  SerializeMdContext,
} from './mapping-types';
import type {
  Html,
  MdxFlowExpression,
  MdxJsxAttribute,
  MdxJsxExpressionAttribute,
  MdxJsxFlowElement,
  MdxJsxTextElement,
  MdxTextExpression,
  Nodes,
  Paragraph,
  Parent,
  PhrasingContent,
  Root,
  RootContent as MdRootContent,
  Text as MdText,
  UnistNode,
} from './mdast';
import { copyEscapes, isEscapedIn } from './read';
import {
  escapeMarkdownTagAttribute,
  getMarkdownTagRepair,
  getRepairImpact,
  type MarkdownTagRegistry,
} from './rules/tags';
import type { MarkdownSchemaView } from './schema';
import type { MarkdownMarks as MdMarks } from './types';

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

const findFlowHtmlBlocks = (tree: Root): Set<Html> => {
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

/** What stands in a line without being a part of what it says. */
const isLayout = (node: Nodes): boolean =>
  node.type === 'break' ||
  node.type === 'mdxTextExpression' ||
  (node.type === 'text' && !/[^ \t\r\n]/.test(node.value));

/**
 * The block components in a line with other content, in a heading, or with a mark or
 * link around them. Each splits its line in the document. Tags alone in a paragraph
 * read as blocks in MDX too.
 */
const findMisplacedTags = (
  tree: Root,
  tags: MarkdownTagRegistry
): Set<UnistNode> => {
  const misplaced = new Set<UnistNode>();
  const visit = (parent: Nodes) => {
    const blocks: UnistNode[] = [];
    let isMixed = parent.type === 'heading';
    const scan = (nodes: readonly Nodes[], isWrapped: boolean) => {
      for (const node of nodes) {
        if (
          node.type === 'delete' ||
          node.type === 'emphasis' ||
          node.type === 'link' ||
          node.type === 'strong'
        ) {
          scan(node.children, true);
          continue;
        }
        if (!isMdxJsxNode(node)) isMixed ||= !isLayout(node);
        else if (
          node.type === 'mdxJsxTextElement' &&
          tags.get(node.name ?? '') === 'block'
        ) {
          if (isWrapped) misplaced.add(node);
          else blocks.push(node);
        }
        visit(node);
      }
    };

    if ('children' in parent) scan(parent.children, false);
    if (isMixed) for (const tag of blocks) misplaced.add(tag);
  };

  visit(tree);

  return misplaced;
};

/** What a node cannot say by itself, because it depends on what is around it. */
export const readSurroundings = (
  tree: Root,
  { mappings, mdx }: Pick<DeserializeMdContext, 'mappings' | 'mdx'>
): Pick<DeserializeMdContext, 'flowHtmlBlocks' | 'misplacedTags'> => ({
  flowHtmlBlocks: findFlowHtmlBlocks(tree),
  ...(mdx ? { misplacedTags: findMisplacedTags(tree, mappings.tags) } : {}),
});

/** Beside a block, a line ending is layout, and so are spaces without a text. */
const trimRun = (
  run: readonly Descendant[],
  hasAbove: boolean,
  hasBelow: boolean
): Descendant[] => {
  const saysSomething = (node: Descendant) =>
    !isTextNode(node) || /[^ \t\r\n]/.test(node.text);
  const endsLine = (node: Descendant) =>
    isTextNode(node) && /[\r\n]/.test(node.text);
  const first = run.findIndex(saysSomething);
  const end = run.findLastIndex(saysSomething) + 1;

  if (end === 0) return hasAbove || hasBelow ? [] : [...run];

  return run.slice(
    hasAbove && run.slice(0, first).some(endsLine) ? first : 0,
    hasBelow && run.slice(end).some(endsLine) ? end : undefined
  );
};

const omitComment = (
  node: Html | MdxFlowExpression | MdxTextExpression,
  options: DeserializeMdContext
) => {
  options.report({
    action: 'dropped',
    code: 'markdown-unsupported-node',
    impact: 'lossless',
    message:
      node.type === 'html'
        ? 'Markdown HTML comment was omitted.'
        : 'MDX comment was omitted.',
    nodeType: node.type,
    owner: 'markdown',
    phase: 'parse',
    severity: 'warning',
    source: options.sourceLocation(node),
  });

  return [];
};

const expression = (
  node: MdxFlowExpression | MdxTextExpression,
  _marks: MdMarks,
  options: DeserializeMdContext
) => (MDX_COMMENT.test(node.value) ? omitComment(node, options) : undefined);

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
          ...getRepairImpact(options),
          code: 'markdown-tag-repair',
          message: `Markdown tag ${value} is ${repair.repair} and was kept as text.`,
          reason: repair.repair,
          source: options.sourceLocation(node),
          tag: TAG_NAME.exec(value)?.[1] ?? value,
        });
      }

      return { ...marks, text: value };
    }
    if (isOnlyBrHtml(value)) {
      return { text: decodeBrHtml(value) };
    }
    if (HTML_COMMENT.test(value)) return omitComment(node, options);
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
  mdxFlowExpression: expression,
  mdxTextExpression: expression,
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
    const flushInlineNodes = (hasBelow: boolean) => {
      const run = trimRun(inlineNodes, elements.length > 0, hasBelow);

      if (run.length > 0) elements.push({ children: run, type: paragraphType });
      inlineNodes = [];
    };

    children.forEach((child) => {
      if (
        isElementNode(child) &&
        options.isBlock(child) &&
        !options.isInline(child)
      ) {
        flushInlineNodes(true);
        elements.push(child);
      } else {
        inlineNodes.push(child);
      }
    });

    flushInlineNodes(false);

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

  if (textWire) encodeTrailingParagraphBreaks(children, options.mdx);

  return { children: children as Paragraph['children'], type: 'paragraph' };
};

const BR_TAG = /<br\s*\/?>/gi;
const ONLY_BR_TAGS = /^(?:\s*<br\s*\/?>)+\s*$/i;
const SINGLE_BR_TAG = /^<br\s*\/?>$/i;

// The writer prints it between two blocks its join keeps apart.
const WRITER_SEPARATOR = '<!---->';
const MDX_WRITER_SEPARATOR = '/**/';
const WRITTEN_BREAK_HTML = '<br />';
const TRAILING_BREAK_HTML = '\n<br />';

/**
 * The first break of a paragraph that holds only hard breaks. `<br />` alone
 * on a paragraph's first line opens an HTML block, which reads back as an
 * empty paragraph; the comment after it keeps the line a paragraph and drops
 * on import.
 */
const LONE_BREAK_HTML = `${WRITTEN_BREAK_HTML}${WRITER_SEPARATOR}`;

/** Markdown drops an empty paragraph, so the writer gives it this text. */
const EMPTY_PARAGRAPH_TEXT = '\u200B';
const LITERAL_EMPTY_PARAGRAPH_HTML = '&#x200B;';
const LITERAL_CARRIAGE_RETURN_HTML = '&#xD;';

/** Whether the writer of paragraphs made this HTML from a line break. */
export const isWrittenBreak = (value: string): boolean =>
  value === LONE_BREAK_HTML ||
  value === TRAILING_BREAK_HTML ||
  value === WRITTEN_BREAK_HTML;

export const isSingleBrHtml = (node: MdRootContent): node is Html =>
  node.type === 'html' && SINGLE_BR_TAG.test(node.value);

const isOnlyBrHtml = (value: string): boolean => ONLY_BR_TAGS.test(value);

const decodeBrHtml = (value: string): string => value.replace(BR_TAG, '\n');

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
      !isEscapedIn(node, 0, node.value.length)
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

const withoutLoneBreakSeparators = (
  children: Paragraph['children']
): Paragraph['children'] =>
  children.filter((child, index) => {
    const previous = children[index - 1];

    return !(
      ((child.type === 'html' && child.value === WRITER_SEPARATOR) ||
        (child.type === 'mdxTextExpression' &&
          child.value === MDX_WRITER_SEPARATOR)) &&
      previous?.type === 'html' &&
      previous.value === WRITTEN_BREAK_HTML
    );
  });

const withoutTrailingBreakMarkup = (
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

    copyEscapes(previous, trimmed);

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

const dropLineEndingAfterBr = (
  value: string,
  previousSibling: MdRootContent | null
): string =>
  endsWithBr(previousSibling) && value.startsWith('\n')
    ? value.slice(1)
    : value;

const withUnmarkedLineEndings = (text: string, marks: MdMarks) =>
  text.includes('\n')
    ? text
        .split(/(\n)/)
        .filter(Boolean)
        .map((part) =>
          part === '\n' ? { text: part } : { ...marks, text: part }
        )
    : { ...marks, text };

/** Markdown has no hard break at the end of a paragraph, so it becomes `<br />`. */
const encodeTrailingParagraphBreaks = (
  children: MdRootContent[],
  isMdx: boolean
): void => {
  if (children.at(-1)?.type !== 'break') return;
  let index = children.length - 2;

  for (; index >= 0 && children[index].type === 'break'; index -= 1) {
    children[index] = { type: 'html', value: WRITTEN_BREAK_HTML };
  }
  children[children.length - 1] = {
    type: 'html',
    // On a line of its own, a tag is a block in MDX.
    value: isMdx ? WRITTEN_BREAK_HTML : TRAILING_BREAK_HTML,
  };
  if (index < 0) children[0] = { type: 'html', value: LONE_BREAK_HTML };
};

export const startsWithLineBreak = (
  node: PhrasingContent | undefined
): boolean => {
  if (!node) return false;
  if (node.type === 'break') return true;
  if (node.type === 'html') return isWrittenBreak(node.value);
  if (node.type === 'text' || node.type === 'inlineCode') {
    return node.value.startsWith('\n');
  }

  return 'children' in node && startsWithLineBreak(node.children[0]);
};

const isBlockElement = (
  node: Descendant | undefined,
  options: DeserializeMdContext
) => isElementNode(node) && options.isBlock(node) && !options.isInline(node);

const isLineBreakLeaf = (node: Descendant | undefined): boolean =>
  isTextNode(node) && node.text === '\n';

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

const createEmptyParagraphPlaceholder = (
  node: ElementNode,
  preserveEmptyParagraphs: boolean | undefined
) => {
  const [only] = node.children;

  return node.children.length === 1 &&
    isTextNode(only) &&
    only.text === '' &&
    preserveEmptyParagraphs !== false
    ? {
        only,
        placeholder: { ...only, text: EMPTY_PARAGRAPH_TEXT },
      }
    : undefined;
};

export const UNLANDED_MARKDOWN_PARAGRAPH_TYPE = 'markdown:paragraph';

export const getMarkdownParagraphType = (
  registry: Pick<PluginFormatRegistry, 'type'>
) => registry.type('paragraph') ?? UNLANDED_MARKDOWN_PARAGRAPH_TYPE;

export const landsMarkdownParagraph = (
  registry: Pick<PluginFormatRegistry, 'type'>
) => registry.type('paragraph') === undefined;

export const groupMarkdownInlineRuns = (
  children: readonly Descendant[],
  options: Readonly<{
    defaultEmpty?: boolean;
    isBlock: (node: ElementNode) => boolean;
    paragraphType: string;
  }>
): ElementNode[] => {
  const content: ElementNode[] = [];
  let inline: Descendant[] = [];
  const flush = () => {
    if (inline.length === 0) return;
    content.push({
      children: inline,
      type: options.paragraphType,
    });
    inline = [];
  };

  for (const child of children) {
    if (isElementNode(child) && options.isBlock(child)) {
      flush();
      content.push(child);
    } else {
      inline.push(child);
    }
  }
  flush();

  return content.length > 0 || !options.defaultEmpty
    ? content
    : [
        {
          children: [{ text: '' }],
          type: options.paragraphType,
        },
      ];
};

export const isMdxJsxNode = (
  node: UnistNode
): node is MdxJsxFlowElement | MdxJsxTextElement =>
  node.type === 'mdxJsxTextElement' || node.type === 'mdxJsxFlowElement';

const serializeUnknownMdxChild = (child: UnistNode): string => {
  if (isMdxJsxNode(child)) {
    return serializeUnknownMdxNode(child);
  }

  if ('value' in child && typeof child.value === 'string') {
    return child.value;
  }

  if ('children' in child && Array.isArray(child.children)) {
    return child.children.map(serializeUnknownMdxChild).join('');
  }

  return '';
};

const serializeUnknownMdxAttributes = (
  attributes?: Array<MdxJsxAttribute | MdxJsxExpressionAttribute>
) => {
  if (!attributes?.length) return '';

  const serialized = attributes.map((attribute) => {
    if (attribute.type === 'mdxJsxExpressionAttribute') {
      return `{${attribute.value}}`;
    }

    const { name, value } = attribute;

    if (value === undefined || value === null) return name;

    return typeof value === 'string'
      ? `${name}="${escapeMarkdownTagAttribute(value)}"`
      : `${name}={${value.value}}`;
  });

  return serialized.length > 0 ? ` ${serialized.join(' ')}` : '';
};

export const serializeUnknownMdxNode = (
  mdastNode: MdxJsxFlowElement | MdxJsxTextElement
) => {
  const name = mdastNode.name ?? '';
  const attrs = serializeUnknownMdxAttributes(mdastNode.attributes);
  const openTag = `<${name}${attrs}`;
  const unclosed = getMarkdownTagRepair(mdastNode)?.repair === 'unclosed';

  if (!mdastNode.children?.length && (name || unclosed)) {
    return unclosed ? `${openTag}>` : `${openTag} />`;
  }

  const inner = mdastNode.children
    .map(serializeUnknownMdxChild)
    .join(mdastNode.type === 'mdxJsxFlowElement' ? '\n' : '');

  if (mdastNode.type === 'mdxJsxFlowElement') {
    return unclosed
      ? `${openTag}>\n${inner}`
      : `${openTag}>\n${inner}\n</${name}>`;
  }

  return unclosed ? `${openTag}>${inner}` : `${openTag}>${inner}</${name}>`;
};

export const toMarkdownBlockContent = (
  context: MarkdownConversionContext,
  children: readonly Descendant[]
): ElementNode[] =>
  groupMarkdownInlineRuns(children, {
    defaultEmpty: true,
    isBlock: (child) => context.isBlock(child) && !context.isInline(child),
    paragraphType: getMarkdownParagraphType(context.registry),
  });

/** The content of a lone paragraph that says nothing but its text: no list item. */
export const toMarkdownCaptionContent = (
  context: MarkdownConversionContext,
  children: readonly Descendant[]
): readonly Descendant[] | null => {
  const [block, ...more] = toMarkdownBlockContent(context, children);
  const isPlain =
    block.type === getMarkdownParagraphType(context.registry) &&
    Object.keys(block).every((key) => key === 'children' || key === 'type');

  return isPlain && more.length === 0 ? block.children : null;
};

export const readPlainMarkdownInlineContent = (
  content: readonly Descendant[]
): string | null => {
  if (
    !content.every(
      (child): child is TextNode =>
        isTextNode(child) && Object.keys(child).every((key) => key === 'text')
    )
  ) {
    return null;
  }

  return content.map((child) => child.text).join('');
};
