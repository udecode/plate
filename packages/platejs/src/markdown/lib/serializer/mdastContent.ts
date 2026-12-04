import type { MdMdxJsxFlowElement, MdRootContent } from '../mdast';

type MdFlowContent = MdMdxJsxFlowElement['children'][number];
type MdPhrasingContent =
  import('../mdast').MdMdxJsxTextElement['children'][number];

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

export const isMdFlowContent = (node: MdRootContent): node is MdFlowContent =>
  node.type === 'html' || !PHRASING_TYPES.has(node.type);

export const isMdPhrasingContent = (
  node: MdRootContent
): node is MdPhrasingContent => PHRASING_TYPES.has(node.type);
