import type {
  MdxJsxAttribute,
  MdxJsxExpressionAttribute,
  MdxJsxFlowElement,
  MdxJsxTextElement,
  UnistNode,
} from '../mdast';
import type { MarkdownConversionContext } from '../types';
import type { Descendant, ElementNode, TextNode } from './coreCompat';
import { TextApi } from './coreCompat';
import {
  getMarkdownParagraphType,
  groupMarkdownInlineRuns,
} from './markdownParagraph';
import {
  escapeMarkdownTagAttribute,
  getMarkdownTagRepair,
} from './markdownTags';

export { groupMarkdownInlineRuns };

const MDX_ATTR_NAME_TO_HTML_ATTR: Record<string, string> = {
  className: 'class',
  htmlFor: 'for',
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

    const name = MDX_ATTR_NAME_TO_HTML_ATTR[attribute.name] ?? attribute.name;

    if (attribute.value === undefined || attribute.value === null) {
      return name;
    }

    if (
      typeof attribute.value === 'object' &&
      attribute.value.type === 'mdxJsxAttributeValueExpression'
    ) {
      return `${name}={${attribute.value.value}}`;
    }

    return typeof attribute.value === 'string'
      ? `${name}="${escapeMarkdownTagAttribute(attribute.value)}"`
      : name;
  });

  return serialized.length > 0 ? ` ${serialized.join(' ')}` : '';
};

export const serializeUnknownMdxNode = (
  mdastNode: MdxJsxFlowElement | MdxJsxTextElement
) => {
  const attrs = serializeUnknownMdxAttributes(mdastNode.attributes);
  const openTag = `<${mdastNode.name}${attrs}`;
  const unclosed = getMarkdownTagRepair(mdastNode)?.repair === 'unclosed';

  if (!mdastNode.children?.length) {
    return unclosed ? `${openTag}>` : `${openTag} />`;
  }

  const inner = mdastNode.children
    .map(serializeUnknownMdxChild)
    .join(mdastNode.type === 'mdxJsxFlowElement' ? '\n' : '');

  if (mdastNode.type === 'mdxJsxFlowElement') {
    return unclosed
      ? `${openTag}>\n${inner}`
      : `${openTag}>\n${inner}\n</${mdastNode.name}>`;
  }

  return unclosed
    ? `${openTag}>${inner}`
    : `${openTag}>${inner}</${mdastNode.name}>`;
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

export const toMarkdownCaptionContent = (
  context: MarkdownConversionContext,
  children: readonly Descendant[]
): readonly Descendant[] | null => {
  const blocks = toMarkdownBlockContent(context, children);
  const paragraphType = getMarkdownParagraphType(context.registry);

  return blocks.length === 1 && blocks[0].type === paragraphType
    ? blocks[0].children
    : null;
};

export const readPlainMarkdownInlineContent = (
  content: readonly Descendant[]
): string | null => {
  if (
    !content.every(
      (child): child is TextNode =>
        TextApi.isText(child) &&
        Object.keys(child).every((key) => key === 'text')
    )
  ) {
    return null;
  }

  return content.map((child) => child.text).join('');
};
