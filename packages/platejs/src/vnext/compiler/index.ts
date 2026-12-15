import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isTextNode,
} from '../core';

export interface CompiledDocumentIR {
  readonly blockCount: number;
  readonly elementTypes: readonly string[];
  readonly textLength: number;
  readonly version: 1;
}

export function compileDocumentIR(
  source: DocumentValue | readonly Descendant[]
): CompiledDocumentIR {
  const children = Array.isArray(source)
    ? source
    : (source as DocumentValue).children;
  const types = new Set<string>();
  let textLength = 0;

  const walk = (nodes: readonly Descendant[]) => {
    for (const n of nodes) {
      if (isTextNode(n)) {
        textLength += n.text.length;
      } else if (isElementNode(n)) {
        types.add(n.type);
        walk(n.children);
      }
    }
  };
  walk(children);

  return {
    blockCount: children.length,
    elementTypes: [...types].sort(),
    textLength,
    version: 1,
  };
}
