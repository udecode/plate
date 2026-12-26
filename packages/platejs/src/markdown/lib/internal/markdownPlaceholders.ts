import { type ElementNode, isElementNode } from '../../../core';
import {
  assertOptionsObject,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../../../interchange/conversion-laws';
import { mdastToSlate } from '../deserializer/mdastToSlate';
import type {
  List,
  ListItem,
  Nodes,
  Root,
  RootContent as MdRootContent,
  MdxJsxFlowElement,
  MdxJsxTextElement,
} from '../mdast';
import type {
  MarkdownParsePolicy,
  MarkdownPlaceholderParseOptions,
  MarkdownPlaceholderParseResult,
  MarkdownPlaceholderSegment,
} from '../types';
import type { DeserializeMdContext } from './conversionTypes';
import {
  checkMarkdownTreeLimits,
  createMarkdownSourceLocation,
  MarkdownDiagnostics,
  ReportedMarkdownFailureError,
} from './markdownDiagnostics';
import { findMarkdownFlowHtmlBlocks } from './markdownIntrinsics';
import {
  checkUnlandedParagraphConflict,
  failedMarkdownParse,
  parseMarkdownAst,
  reportByteLimit,
  validateMarkdownFragmentBlocks,
} from './markdownParse';
import { getMarkdownParser } from './markdownParser';
import {
  getMergedOptionsDeserialize,
  type MarkdownRuntime,
} from './markdownRuntime';
import { cleanMarkdownDestinations } from './markdownSafety';
import { getMarkdownTagRepair, MARKDOWN_TAG_NAME } from './markdownTags';

const isPlaceholderFlowNode = (
  node: MdRootContent,
  tag: string
): node is MdxJsxFlowElement =>
  node.type === 'mdxJsxFlowElement' && node.name === tag;

const isPlaceholderTextNode = (
  node: Nodes,
  tag: string
): node is MdxJsxTextElement =>
  node.type === 'mdxJsxTextElement' && node.name === tag;

const isEscapedOrTagMatch = (html: string, tag: string): boolean => {
  const escapedTag = tag.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');

  return new RegExp(`<\\/?${escapedTag}(?=[\\s/>]|$)`, 'i').test(html);
};

const reportPlaceholderTagError = (
  diagnostics: MarkdownDiagnostics,
  tag: string,
  message: string,
  node?: Nodes,
  source?: string
) => {
  const location =
    node && source
      ? createMarkdownSourceLocation(node, source, true)
      : undefined;

  diagnostics.report({
    action: 'dropped',
    code: 'markdown-unsupported-node',
    impact: 'lossy',
    message,
    nodeType: tag,
    owner: 'markdown',
    phase: 'parse',
    severity: 'error',
    ...(location ? { source: location } : {}),
  });
};

const readPlaceholderRef = (
  node: MdxJsxFlowElement,
  tag: string,
  source: string,
  diagnostics: MarkdownDiagnostics
): string | null => {
  if (getMarkdownTagRepair(node)) {
    reportPlaceholderTagError(
      diagnostics,
      tag,
      `Placeholder tag <${tag}> must be self-closing and properly balanced.`,
      node,
      source
    );

    return null;
  }

  if (node.children.length > 0) {
    reportPlaceholderTagError(
      diagnostics,
      tag,
      `Placeholder tag <${tag}> cannot contain nested content.`,
      node,
      source
    );

    return null;
  }

  const startOffset = node.position?.start.offset;
  const endOffset = node.position?.end.offset;

  if (
    typeof startOffset === 'number' &&
    typeof endOffset === 'number' &&
    !source.slice(startOffset, endOffset).trimEnd().endsWith('/>')
  ) {
    reportPlaceholderTagError(
      diagnostics,
      tag,
      `Placeholder tag <${tag}> must be self-closing.`,
      node,
      source
    );

    return null;
  }

  if (node.attributes.length !== 1) {
    reportPlaceholderTagError(
      diagnostics,
      tag,
      `Placeholder tag <${tag}> must declare exactly one string "ref" attribute.`,
      node,
      source
    );

    return null;
  }

  const attribute = node.attributes[0];

  if (
    attribute?.type !== 'mdxJsxAttribute' ||
    attribute.name !== 'ref' ||
    typeof attribute.value !== 'string' ||
    attribute.value.length === 0
  ) {
    reportPlaceholderTagError(
      diagnostics,
      tag,
      `Placeholder tag <${tag}> must declare a non-empty string "ref" attribute.`,
      node,
      source
    );

    return null;
  }

  return attribute.value;
};

const assertNoNestedPlaceholderTag = (
  node: Nodes,
  tag: string,
  source: string,
  diagnostics: MarkdownDiagnostics
) => {
  if (isPlaceholderTextNode(node, tag)) {
    reportPlaceholderTagError(
      diagnostics,
      tag,
      `Placeholder tag <${tag}> cannot appear inline or inside a table cell.`,
      node,
      source
    );

    return;
  }

  if (node.type === 'mdxJsxFlowElement' && node.name === tag) {
    reportPlaceholderTagError(
      diagnostics,
      tag,
      `Placeholder tag <${tag}> cannot appear nested inside another block.`,
      node,
      source
    );

    return;
  }

  if (node.type === 'html' && isEscapedOrTagMatch(node.value, tag)) {
    reportPlaceholderTagError(
      diagnostics,
      tag,
      `Placeholder tag <${tag}> is misplaced or unmatched.`,
      node,
      source
    );

    return;
  }

  if ('children' in node) {
    for (const child of node.children) {
      assertNoNestedPlaceholderTag(child, tag, source, diagnostics);
    }
  }
};

type PlaceholderMdastChunk =
  | Readonly<{ kind: 'mdast'; nodes: MdRootContent[] }>
  | Readonly<{ kind: 'placeholder'; ref: string }>;

const splitListAroundPlaceholders = (
  list: List,
  tag: string,
  source: string,
  diagnostics: MarkdownDiagnostics,
  pushPlaceholder: (ref: string) => void,
  pushMdast: (node: MdRootContent) => void
) => {
  let pendingItems: ListItem[] = [];
  let itemOffset = 0;
  let runStartOffset = 0;

  const flushItems = () => {
    if (pendingItems.length === 0) return;

    const start =
      list.ordered && typeof list.start === 'number'
        ? list.start + runStartOffset
        : list.start;

    pushMdast({
      ...list,
      children: pendingItems,
      ...(list.ordered ? { start } : {}),
    });
    pendingItems = [];
  };

  for (const item of list.children) {
    const firstChild = item.children[0];
    const secondChild = item.children[1];
    const isBarePlaceholder =
      item.children.length === 1 &&
      firstChild !== undefined &&
      isPlaceholderFlowNode(firstChild, tag);
    const isPlaceholderWithNestedList =
      item.children.length === 2 &&
      firstChild !== undefined &&
      isPlaceholderFlowNode(firstChild, tag) &&
      secondChild?.type === 'list';

    if (isBarePlaceholder || isPlaceholderWithNestedList) {
      flushItems();
      const ref = readPlaceholderRef(firstChild, tag, source, diagnostics);

      if (ref !== null) {
        pushPlaceholder(ref);
      }
      if (isPlaceholderWithNestedList) {
        splitListAroundPlaceholders(
          secondChild,
          tag,
          source,
          diagnostics,
          pushPlaceholder,
          pushMdast
        );
      }
      itemOffset += 1;
      runStartOffset = itemOffset;
      continue;
    }

    assertNoNestedPlaceholderTag(item, tag, source, diagnostics);
    if (pendingItems.length === 0) runStartOffset = itemOffset;
    pendingItems.push(item);
    itemOffset += 1;
  }

  flushItems();
};

export const parseMarkdownPlaceholdersWithRuntime = (
  runtime: MarkdownRuntime,
  source: string,
  options: MarkdownPlaceholderParseOptions
): MarkdownPlaceholderParseResult => {
  assertOptionsObject('Markdown placeholder parse', options);
  const lossPolicy = resolveLossPolicy(options.lossPolicy);
  const limits = resolveTextParseLimits('Markdown', options.limits);
  const parseOptions: MarkdownParsePolicy = {
    limits,
    lossPolicy,
  };

  const diagnostics = new MarkdownDiagnostics();
  const { tag } = options;

  if (typeof tag !== 'string') {
    throw new TypeError('Markdown placeholder tag must be a string.');
  }

  if (!MARKDOWN_TAG_NAME.test(tag)) {
    reportPlaceholderTagError(
      diagnostics,
      tag,
      `Placeholder tag "${tag}" must match ${MARKDOWN_TAG_NAME}.`
    );

    return failedMarkdownParse(diagnostics);
  }

  if (runtime.formats.tags.has(tag)) {
    reportPlaceholderTagError(
      diagnostics,
      tag,
      `Placeholder tag "${tag}" collides with an already registered Markdown tag.`
    );

    return failedMarkdownParse(diagnostics);
  }

  if (reportByteLimit(source, parseOptions, diagnostics)) {
    return failedMarkdownParse(diagnostics);
  }

  if (checkUnlandedParagraphConflict(runtime, diagnostics)) {
    return failedMarkdownParse(diagnostics);
  }

  const mergedOptions = getMergedOptionsDeserialize(runtime, parseOptions, {
    diagnostics,
    positionsReferToSource: true,
    source,
  });
  const parser = getMarkdownParser(runtime, tag);

  let root: Root;

  try {
    root = parseMarkdownAst(parser, source);
  } catch (error) {
    if (error instanceof ReportedMarkdownFailureError) {
      return failedMarkdownParse(diagnostics);
    }
    throw error;
  }

  const syntaxNodes = checkMarkdownTreeLimits(
    root,
    mergedOptions.limits,
    mergedOptions.report
  );

  if (syntaxNodes === null) {
    return failedMarkdownParse(diagnostics);
  }

  cleanMarkdownDestinations(root, {
    lossPolicy: mergedOptions.lossPolicy,
    phase: 'parse',
    report: mergedOptions.report,
    sourceLocation: mergedOptions.sourceLocation,
  });

  const flowHtmlBlocks = findMarkdownFlowHtmlBlocks(root);

  const chunks: PlaceholderMdastChunk[] = [];
  let pendingMdast: MdRootContent[] = [];

  const flushPendingMdast = () => {
    if (pendingMdast.length === 0) return;
    chunks.push({ kind: 'mdast', nodes: pendingMdast });
    pendingMdast = [];
  };

  const pushMdast = (node: MdRootContent) => {
    pendingMdast.push(node);
  };

  for (const child of root.children) {
    if (isPlaceholderFlowNode(child, tag)) {
      flushPendingMdast();
      const ref = readPlaceholderRef(child, tag, source, diagnostics);

      if (ref !== null) {
        chunks.push({ kind: 'placeholder', ref });
      }
      continue;
    }

    if (child.type === 'list') {
      splitListAroundPlaceholders(
        child,
        tag,
        source,
        diagnostics,
        (ref) => {
          flushPendingMdast();
          chunks.push({ kind: 'placeholder', ref });
        },
        pushMdast
      );
      continue;
    }

    assertNoNestedPlaceholderTag(child, tag, source, diagnostics);
    pushMdast(child);
  }

  flushPendingMdast();

  if (diagnostics.failure()) {
    return failedMarkdownParse(diagnostics);
  }

  const slateOptions: DeserializeMdContext = {
    ...mergedOptions,
    flowHtmlBlocks,
  };
  const segments: MarkdownPlaceholderSegment[] = [];

  for (const chunk of chunks) {
    if (chunk.kind === 'placeholder') {
      segments.push(Object.freeze({ kind: 'placeholder', ref: chunk.ref }));
      continue;
    }

    const subRoot: Root = {
      children: chunk.nodes,
      type: 'root',
    };
    const converted = mdastToSlate(subRoot, slateOptions);

    if (diagnostics.failure()) {
      return failedMarkdownParse(diagnostics);
    }

    const blocks = validateMarkdownFragmentBlocks(
      runtime,
      converted,
      diagnostics
    );

    if (!blocks) return failedMarkdownParse(diagnostics);

    segments.push(
      Object.freeze({
        kind: 'nodes',
        nodes: Object.freeze(
          blocks.filter((node): node is ElementNode => isElementNode(node))
        ),
      })
    );
  }

  return Object.freeze({
    diagnostics: diagnostics.warnings(),
    ok: true,
    segments: Object.freeze(segments),
  });
};
