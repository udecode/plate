import type { CompiledSchema } from './schema';
import { type Descendant, type ElementNode, isTextNode } from './types';

export const RTL_RE = /[\u0590-\u08FF\u200F\uFB1D-\uFDFF\uFE70-\uFEFC]/u;
const DIR_RE = /[\p{L}\u061C\u200E\u200F]/u;

const getTextDirection = (value: string): 'ltr' | 'rtl' | undefined => {
  const m = DIR_RE.exec(value);
  return m ? (RTL_RE.test(m[0]) ? 'rtl' : 'ltr') : undefined;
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
