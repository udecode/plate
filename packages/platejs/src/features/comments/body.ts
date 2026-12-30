import {
  type Editor,
  type ElementNode,
  facet,
  isElementNode,
  isTextNode,
  type Json,
  type NodeJSON,
  plainTextFacet,
  schemaFacet,
  type TextNode,
} from '../../core';
import { getCommentBodyText, isPlainJsonValue } from './admission';
import type { CommentBodyValue, FitCommentBodyOptions } from './types';

const MAX_FIT_DEPTH = 256;

const RESERVED_ELEMENT_KEYS = new Set([
  'children',
  'type',
  'id',
  'childRoots',
  '__proto__',
  'constructor',
  'prototype',
]);

const isSafeUrl = (value: unknown): boolean => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  ) {
    return true;
  }
  return /^(?:https?|mailto|tel):/i.test(trimmed);
};

const BOOLEAN_MARK_KEYS = new Set([
  'bold',
  'code',
  'highlight',
  'italic',
  'kbd',
  'strikethrough',
  'sub',
  'sup',
  'underline',
]);

const isValidMarkValue = (
  key: string,
  spec:
    | 'flag'
    | 'set'
    | 'value'
    | Readonly<{
        holds?: string;
        kind?: string;
        validate?: (value: unknown) => boolean;
        values?: readonly string[];
      }>,
  value: Json
): boolean => {
  if (spec === 'set') {
    return Array.isArray(value) || typeof value === 'string';
  }
  if (spec === 'value') {
    return BOOLEAN_MARK_KEYS.has(key) ? typeof value === 'boolean' : true;
  }
  if (spec === 'flag') {
    return typeof value === 'boolean';
  }
  if (spec.validate && !spec.validate(value)) return false;
  switch (spec.kind) {
    case 'boolean': {
      return typeof value === 'boolean';
    }
    case 'string': {
      return typeof value === 'string';
    }
    case 'number': {
      return typeof value === 'number';
    }
    case 'enum': {
      return (
        typeof value === 'string' &&
        (!spec.values || spec.values.includes(value))
      );
    }
    case 'array': {
      return Array.isArray(value);
    }
    case 'object': {
      return (
        typeof value === 'object' && value !== null && !Array.isArray(value)
      );
    }
    case 'json': {
      return BOOLEAN_MARK_KEYS.has(key) ? typeof value === 'boolean' : true;
    }
    default: {
      if (spec.holds === 'set') {
        return Array.isArray(value) || typeof value === 'string';
      }
      return BOOLEAN_MARK_KEYS.has(key) ? typeof value === 'boolean' : true;
    }
  }
};

const fitTextNode = (node: TextNode, to: Editor): TextNode => {
  const schemaMarks = to.state.schema.marks;
  const detailedMarks = facet(to.state, schemaFacet).marks;
  const out: Record<string, Json> = { text: node.text };
  for (const [key, value] of Object.entries(node)) {
    if (key === 'text' || value === undefined) continue;
    if (!Object.hasOwn(schemaMarks, key)) continue;
    if (!isPlainJsonValue(value)) continue;
    const spec = detailedMarks.get(key) ?? schemaMarks[key];
    if (spec && !isValidMarkValue(key, spec, value)) continue;
    out[key] = value;
  }
  return out as unknown as TextNode;
};

const textFromNode = (node: NodeJSON, from?: Editor): string => {
  if (isTextNode(node)) return node.text;
  if (from && isElementNode(node)) {
    const encoder = facet(from, plainTextFacet).get(node.type);
    if (encoder) {
      try {
        return encoder.encode({ node, state: from.state });
      } catch {
        // Fallback to recursive text extraction.
      }
    }
    if (from.state.schema.nodes[node.type]?.void) {
      const rec = node as Readonly<Record<string, unknown>>;
      if (node.type === 'mention') {
        const label =
          typeof rec.label === 'string'
            ? rec.label
            : typeof rec.value === 'string'
              ? rec.value
              : '';
        if (label) return `@${label}`;
      } else if (node.type === 'date') {
        const val =
          typeof rec.value === 'string'
            ? rec.value
            : typeof rec.date === 'string'
              ? rec.date
              : '';
        if (val) return val;
      } else if (
        node.type === 'inlineEquation' ||
        node.type === 'equation' ||
        node.type === 'inline_equation'
      ) {
        const tex =
          typeof rec.latex === 'string'
            ? rec.latex
            : typeof rec.tex === 'string'
              ? rec.tex
              : '';
        if (tex) return tex;
      }
    }
  }
  return getCommentBodyText([node]);
};

const flattenInline = (
  nodes: readonly NodeJSON[],
  to: Editor,
  from: Editor | undefined,
  depth: number
): NodeJSON[] => {
  if (depth > MAX_FIT_DEPTH) return [{ text: '' }];
  const schemaNodes = to.state.schema.nodes;
  const out: NodeJSON[] = [];
  for (const child of nodes) {
    if (isTextNode(child)) {
      out.push(fitTextNode(child, to));
      continue;
    }
    if (!isElementNode(child)) continue;
    const spec = schemaNodes[child.type];
    if (spec?.inline) {
      if (child.type === 'link' || child.type === 'a') {
        const { url } = child;
        if (!isSafeUrl(url)) {
          out.push(...flattenInline(child.children, to, from, depth + 1));
          continue;
        }
      }
      const nextProps: Record<string, Json> = {};
      for (const [k, v] of Object.entries(child)) {
        if (RESERVED_ELEMENT_KEYS.has(k) || v === undefined) continue;
        if (isPlainJsonValue(v)) nextProps[k] = v;
      }
      if (spec.void) {
        out.push({
          ...nextProps,
          type: child.type,
          children: [{ text: '' }],
        });
      } else {
        const inner = flattenInline(child.children, to, from, depth + 1);
        out.push({
          ...nextProps,
          type: child.type,
          children: inner.length > 0 ? inner : [{ text: '' }],
        });
      }
      continue;
    }
    const text = textFromNode(child, from);
    if (text) out.push({ text });
  }
  return out.length > 0 ? out : [{ text: '' }];
};

const fitBlock = (
  node: NodeJSON,
  to: Editor,
  from: Editor | undefined,
  depth: number
): ElementNode[] => {
  if (depth > MAX_FIT_DEPTH) {
    return [{ type: 'paragraph', children: [{ text: '' }] }];
  }
  if (isTextNode(node)) {
    return [{ type: 'paragraph', children: [fitTextNode(node, to)] }];
  }
  if (!isElementNode(node)) return [];
  const schemaNodes = to.state.schema.nodes;
  const spec = schemaNodes[node.type];
  if (spec && !spec.inline) {
    const nextProps: Record<string, Json> = {};
    for (const [k, v] of Object.entries(node)) {
      if (RESERVED_ELEMENT_KEYS.has(k) || v === undefined) continue;
      if (isPlainJsonValue(v)) nextProps[k] = v;
    }
    if (spec.void) {
      return [{ ...nextProps, type: node.type, children: [{ text: '' }] }];
    }
    const holdsBlocks =
      typeof spec.content === 'string' &&
      !spec.content.includes('inline') &&
      !spec.content.includes('text');
    if (holdsBlocks) {
      const fittedChildren = node.children.flatMap((child) =>
        fitBlock(child, to, from, depth + 1)
      );
      if (fittedChildren.length > 0) {
        return [{ ...nextProps, type: node.type, children: fittedChildren }];
      }
    } else {
      const inlineChildren = flattenInline(node.children, to, from, depth + 1);
      return [{ ...nextProps, type: node.type, children: inlineChildren }];
    }
  }
  const fromSchemaNodes = from?.state.schema.nodes;
  const hasBlockChildren = node.children.some(
    (c) =>
      isElementNode(c) &&
      !schemaNodes[c.type]?.inline &&
      !fromSchemaNodes?.[c.type]?.inline
  );
  if (hasBlockChildren) {
    return node.children.flatMap((c) => fitBlock(c, to, from, depth + 1));
  }
  const inlineChildren = flattenInline(node.children, to, from, depth + 1);
  return [{ type: 'paragraph', children: inlineChildren }];
};

/** Adapts a comment body node array to the schema and text-mark capabilities of `options.to`. */
export function fitCommentBody(
  body: CommentBodyValue | string,
  options: FitCommentBodyOptions
): CommentBodyValue {
  if (typeof body === 'string') {
    const lines = body.split('\n');
    return lines.map((line) => ({
      type: 'paragraph',
      children: [{ text: line }],
    }));
  }
  if (!Array.isArray(body) || body.length === 0) {
    return [{ type: 'paragraph', children: [{ text: '' }] }];
  }
  const blocks = body.flatMap((node) =>
    fitBlock(node, options.to, options.from, 0)
  );
  return blocks.length > 0
    ? blocks
    : [{ type: 'paragraph', children: [{ text: '' }] }];
}
