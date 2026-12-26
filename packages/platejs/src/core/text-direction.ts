import type { CompiledSchema } from './schema';
import { type Descendant, type ElementNode, isTextNode } from './types';

export const RTL_RE = /[\u0590-\u08FF\u200F\uFB1D-\uFDFF\uFE70-\uFEFC]/u;
const DIR_RE = /[\p{L}\u061C\u200E\u200F]/u;

const getTextDirection = (value: string): 'ltr' | 'rtl' | undefined => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      return 'ltr';
    }
    if (code >= 128) {
      const m = DIR_RE.exec(i === 0 ? value : value.slice(i));
      if (!m) return undefined;
      const first = m[0].charCodeAt(0);
      return first >= 0x05_90 && RTL_RE.test(m[0]) ? 'rtl' : 'ltr';
    }
  }
  return undefined;
};

const walk = (
  nodes: readonly Descendant[],
  schema?: CompiledSchema
): 'ltr' | 'rtl' | undefined => {
  for (const n of nodes) {
    const d = isTextNode(n)
      ? getTextDirection(n.text)
      : !schema?.isVoid(n.type)
        ? walk(n.children, schema)
        : undefined;
    if (d) return d;
  }
  return undefined;
};

export const getTextBlockDirection = (
  { children, type }: ElementNode,
  schema?: CompiledSchema
): 'ltr' | 'rtl' | undefined => {
  const first = children[0];
  return first &&
    type !== 'code_block' &&
    !schema?.isInline(type) &&
    !schema?.isVoid(type) &&
    (isTextNode(first) || schema?.isInline(first.type))
    ? walk(children, schema)
    : undefined;
};
