import type { Descendant } from '../internal/coreCompat';
import {
  isMdxJsxNode,
  serializeUnknownMdxNode,
} from '../internal/markdownDocument';
import {
  getMarkdownDecoders,
  runMarkdownDecoders,
} from '../internal/markdownMappingsDispatch';
import { getMarkdownParagraphType } from '../internal/markdownParagraph';
import { getMarkdownTagRepair } from '../internal/markdownTags';
import type { MdxJsxFlowElement, RootContent, UnistNode } from '../mdast';
import type { DeserializeMdContext, MarkdownMarks } from '../types';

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

export const buildSlateNode = (
  mdastNode: RootContent | UnistNode,
  marks: MarkdownMarks,
  options: DeserializeMdContext,
  previousSibling: RootContent | null = null
): Descendant[] => {
  if (isMdxJsxNode(mdastNode)) {
    const tag = mdastNode.name ?? '';
    const repair = getMarkdownTagRepair(mdastNode);

    if (repair && !(options.suppressEndTagRepair && repair.atEnd)) {
      options.report({
        code: 'markdown-tag-repair',
        impact: 'lossless',
        message: `Markdown tag <${tag}> is ${repair.repair} and was closed at the end of its container.`,
        reason: repair.repair,
        severity: 'warning',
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

  if (decoded !== undefined) return decoded;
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

  const text = { ...marks, text: serializeUnknownMdxNode(mdastNode) };

  return mdastNode.type === 'mdxJsxTextElement'
    ? [text]
    : [
        {
          children: [text],
          type: getMarkdownParagraphType(options.registry),
        },
      ];
};

const STANDARD_HTML_WRAPPER_TAGS = new Set(['figcaption', 'figure', 'span']);
const STANDARD_HTML_MEDIA_TAGS = new Set(['audio', 'video']);

const readBlockIdentity = (
  node: MdxJsxFlowElement,
  marks: MarkdownMarks,
  options: DeserializeMdContext
): Descendant[] => {
  const id = node.attributes.find(
    (attribute) =>
      attribute.type === 'mdxJsxAttribute' && attribute.name === 'id'
  )?.value;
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
