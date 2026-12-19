import type {
  BlockContent,
  DefinitionContent,
  MdxJsxTextElement,
  RootContent,
} from '../mdast';

type MdFlowContent = BlockContent | DefinitionContent;
type MdPhrasingContent = MdxJsxTextElement['children'][number];

const NON_FLOW_TYPES = new Set([
  'break',
  'delete',
  'emphasis',
  'footnoteReference',
  'image',
  'imageReference',
  'inlineCode',
  'inlineMath',
  'link',
  'linkReference',
  'listItem',
  'mdxJsxTextElement',
  'mdxTextExpression',
  'strong',
  'tableCell',
  'tableRow',
  'text',
  'wikilink',
]);

const PHRASING_TYPES = new Set([
  'break',
  'delete',
  'emphasis',
  'footnoteReference',
  'html',
  'image',
  'imageReference',
  'inlineCode',
  'inlineMath',
  'link',
  'linkReference',
  'mdxJsxTextElement',
  'mdxTextExpression',
  'strong',
  'text',
  'wikilink',
]);

export const isMdFlowContent = (node: RootContent): node is MdFlowContent =>
  node.type === 'html' || !NON_FLOW_TYPES.has(node.type);

export const isMdPhrasingContent = (
  node: RootContent
): node is MdPhrasingContent => PHRASING_TYPES.has(node.type);
