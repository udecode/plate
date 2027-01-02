import {
  type ElementNode,
  facet,
  isElementNode,
  isTextNode,
  type NodeJSON,
  schemaFacet,
} from '../../core';
import { plainText } from '../../core/read';
import type { CommentBodyValue, FitCommentBodyOptions } from './types';

const EMPTY: NodeJSON = { text: '' };
/** Content nested deeper than this is left out. Anybody can send some. */
const MAX_DEPTH = 256;
/** Marks that are on or off. Their schema takes any value. */
const FLAG = /^(?:bold|code|highlight|italic|kbd|strikethrough|underline)$/;
/** Fields that belong to the place of an element and not to what it says. */
const OWN = new Set(['childRoots', 'children', 'id']);
const SAFE_URL = /^\s*(?:[#/]|\.\.?\/|(?:https?|mailto|tel):)/i;

/** Adapts a comment body node array to the schema and text-mark capabilities of `options.to`. */
export function fitCommentBody(
  body: CommentBodyValue | string,
  { from, to }: FitCommentBodyOptions
): CommentBodyValue {
  const { nodes } = to.state.schema;
  const source = (from ?? to).state;
  const schema = facet(to, schemaFacet);
  const isAllowed = (node: NodeJSON, name: string): boolean => {
    if (isElementNode(node)) return !OWN.has(name);
    if (name === 'text') return true;
    const isFlag = !FLAG.test(name) || typeof node[name] === 'boolean';
    return isFlag && schema.marks.has(name);
  };
  const fieldsOf = <T extends NodeJSON>(node: T): T => {
    const bad = schema.invalid(schema, node);
    return Object.fromEntries(
      Object.entries(node).filter(
        ([name]) => !bad.includes(name) && isAllowed(node, name)
      )
    ) as T;
  };
  const paragraph = (children: readonly NodeJSON[]): ElementNode => ({
    children: children.length ? children : [EMPTY],
    type: 'paragraph',
  });
  const fitInline = (
    children: readonly NodeJSON[],
    depth: number
  ): readonly NodeJSON[] => {
    if (depth > MAX_DEPTH) return [EMPTY];
    const all = children.flatMap((node): readonly NodeJSON[] => {
      if (isTextNode(node)) return [fieldsOf(node)];
      const spec = nodes[node.type];
      if (!spec?.inline) {
        const text = plainText(source, node);
        return text ? [{ text }] : [];
      }
      const inside = spec.void ? [EMPTY] : fitInline(node.children, depth + 1);
      const { type, url } = node;
      const isSafe = typeof url === 'string' && SAFE_URL.test(url);
      return (type === 'link' || type === 'a') && !isSafe
        ? inside
        : [{ ...fieldsOf(node), children: inside }];
    });
    return all.length ? all : [EMPTY];
  };
  const isBlock = (node: NodeJSON): boolean =>
    isElementNode(node) &&
    !nodes[node.type]?.inline &&
    !source.schema.nodes[node.type]?.inline;
  const fitBlock = (node: NodeJSON, depth: number): readonly ElementNode[] => {
    if (depth > MAX_DEPTH) return [];
    if (isTextNode(node)) return [paragraph([fieldsOf(node)])];
    const { children, type } = node;
    const fitBlocks = () =>
      children.flatMap((child) => fitBlock(child, depth + 1));
    const spec = nodes[type];
    if (spec && !spec.inline) {
      const own = fieldsOf(node);
      if (spec.void) return [{ ...own, children: [EMPTY] }];
      if (/inline|text/.test(spec.content ?? 'text')) {
        return [{ ...own, children: fitInline(children, depth) }];
      }
      const blocks = fitBlocks();
      if (blocks.length) return [{ ...own, children: blocks }];
    }
    return children.some(isBlock)
      ? fitBlocks()
      : [paragraph(fitInline(children, depth))];
  };
  const blocks =
    typeof body === 'string'
      ? body.split('\n').map((text) => paragraph([{ text }]))
      : body.flatMap((node) => fitBlock(node, 0));
  return blocks.length ? blocks : [paragraph([])];
}
