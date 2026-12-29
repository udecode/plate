import type { Descendant } from '../core';
import { readMarkdownTagAttributes, reportLostAttributes } from './attributes';
import {
  getMarkdownDecoders,
  runMarkdownDecoders,
  unknownTagToFallbackNodes,
} from './contexts';
import type { DeserializeMdContext } from './mapping-types';
import type { MdxJsxFlowElement, RootContent, UnistNode } from './mdast';
import { isMdxJsxNode, isSingleBrHtml } from './paragraphs';
import { getMarkdownTagRepair, getRepairImpact } from './rules/tags';
import type { MarkdownMarks } from './types';

export const convertNodesDeserialize = (
  nodes: RootContent[],
  marks: MarkdownMarks,
  options: DeserializeMdContext,
  previousSibling: RootContent | null = null
): Descendant[] =>
  nodes.flatMap((node, index) =>
    buildSlateNode(
      node,
      marks,
      options,
      index === 0 ? previousSibling : nodes[index - 1]
    )
  );

const buildSlateNode = (
  mdastNode: RootContent | UnistNode,
  marks: MarkdownMarks,
  options: DeserializeMdContext,
  previousSibling: RootContent | null = null
): Descendant[] => {
  if (isMdxJsxNode(mdastNode)) {
    const tag = mdastNode.name ?? '';
    const repair = getMarkdownTagRepair(mdastNode);

    if (repair && !(options.isUnfinished && repair.atEnd)) {
      options.report({
        ...getRepairImpact(options),
        code: 'markdown-tag-repair',
        message: `Markdown tag <${tag}> is ${repair.repair} and was closed at the end of its container.`,
        reason: repair.repair,
        source: options.sourceLocation(mdastNode),
        tag,
      });
    }
    // Persisted block identity: compatible reads only.
    if (mdastNode.type === 'mdxJsxFlowElement' && tag === 'block') {
      return readBlockIdentity(mdastNode, marks, options);
    }
  }

  const decoders = getMarkdownDecoders(options.mappings, mdastNode);
  const decoded = decoders
    ? runMarkdownDecoders(
        decoders,
        mdastNode,
        marks,
        options,
        previousSibling,
        convertNodesDeserialize
      )
    : undefined;

  if (decoded !== undefined) {
    if (
      isMdxJsxNode(mdastNode) &&
      options.misplacedTags?.has(mdastNode) &&
      decoded.some((node) => options.isBlock(node) && !options.isInline(node))
    ) {
      const tag = mdastNode.name ?? '';

      options.report({
        action: 'replaced',
        code: 'markdown-unsupported-node',
        impact: 'lossy',
        message: `Markdown tag <${tag}> is a block in the document, so the content around it was split.`,
        nodeType: tag,
        owner: 'markdown',
        phase: 'parse',
        severity: options.lossPolicy === 'allow' ? 'warning' : 'error',
        source: options.sourceLocation(mdastNode),
      });
    }

    return decoded;
  }
  if (!isMdxJsxNode(mdastNode)) {
    options.report({
      action: 'dropped',
      code: 'markdown-unsupported-node',
      impact: 'lossy',
      message: `Markdown node "${mdastNode.type}" has no installed mapping.`,
      nodeType: mdastNode.type,
      owner: 'markdown',
      phase: 'parse',
      severity: options.lossPolicy === 'allow' ? 'warning' : 'error',
      source: options.sourceLocation(mdastNode),
    });

    return [];
  }

  const nodeType = mdastNode.name || mdastNode.type;

  if (STANDARD_HTML_WRAPPER_TAGS.has(nodeType)) {
    options.report({
      action: 'unwrapped',
      code: 'markdown-unsupported-node',
      impact: 'lossless',
      message: `Markdown HTML wrapper <${nodeType}> was not accepted by an installed mapping and was unwrapped.`,
      nodeType,
      owner: 'markdown',
      phase: 'parse',
      severity: 'warning',
      source: options.sourceLocation(mdastNode),
    });
    readMarkdownTagAttributes(mdastNode);
    reportLostAttributes(mdastNode, options);

    return convertNodesDeserialize(mdastNode.children, marks, options);
  }

  const keepAsRawHtml = STANDARD_HTML_MEDIA_TAGS.has(nodeType);

  options.report({
    action: 'replaced',
    code: 'markdown-unsupported-node',
    impact: keepAsRawHtml ? 'lossless' : 'lossy',
    message: decoders
      ? `Markdown tag <${nodeType}> was not accepted by an installed mapping and was preserved as source text.`
      : `Markdown node "${nodeType}" has no installed mapping and was preserved as source text.`,
    nodeType,
    owner: 'markdown',
    phase: 'parse',
    severity:
      keepAsRawHtml || options.lossPolicy === 'allow' ? 'warning' : 'error',
    source: options.sourceLocation(mdastNode),
  });

  return unknownTagToFallbackNodes(mdastNode, marks, options);
};

const STANDARD_HTML_WRAPPER_TAGS = new Set(['figcaption', 'figure', 'span']);
const STANDARD_HTML_MEDIA_TAGS = new Set(['audio', 'video']);

const readBlockIdentity = (
  node: MdxJsxFlowElement,
  marks: MarkdownMarks,
  options: DeserializeMdContext
): Descendant[] => {
  const { id } = readMarkdownTagAttributes(node);

  reportLostAttributes(node, options);
  const children = convertNodesDeserialize(node.children, marks, options);
  const [block] = children;

  if (
    typeof id === 'string' &&
    id.length > 0 &&
    children.length === 1 &&
    block &&
    'children' in block
  ) {
    return [{ ...block, id }];
  }
  options.report({
    action: 'unwrapped',
    code: 'markdown-unsupported-node',
    impact: 'lossless',
    message:
      'Markdown block identity must wrap one block with a non-empty id; the id was omitted.',
    nodeType: 'block',
    owner: 'markdown',
    phase: 'parse',
    severity: 'warning',
    source: options.sourceLocation(node),
  });

  return children;
};

export const convertChildrenDeserialize = (
  children: RootContent[],
  marks: MarkdownMarks,
  options: DeserializeMdContext
): Descendant[] => {
  if (children.length === 0) {
    return [{ text: '' }];
  }

  return convertNodesDeserialize(children, marks, options);
};

/** One top-level block of a tree, and the nodes that it became. */
export type MarkdownPart = Readonly<{
  nodes: readonly Descendant[];
  root: RootContent;
}>;

export const decodeRoots = (
  roots: readonly RootContent[],
  context: DeserializeMdContext,
  previous: RootContent | null = null
): MarkdownPart[] => {
  let before = previous;

  return roots.map((child) => {
    const isBreak = context.textWire !== false && isSingleBrHtml(child);
    const root: RootContent = isBreak
      ? {
          children: [{ type: 'text', value: '' }],
          position: child.position,
          type: 'paragraph',
        }
      : child;
    const nodes = buildSlateNode(root, {}, context, before);

    before = root;

    return { nodes, root };
  });
};
