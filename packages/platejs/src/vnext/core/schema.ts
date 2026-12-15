import { cloneValue, getNodeAt } from './clone';
import type { Descendant, Path, Point, TextNode } from './types';
import { isElementNode, isTextNode } from './types';

export interface NodeSchema {
  readonly content?: string;
  readonly contentRoots?: readonly string[];
  readonly group?: string;
  readonly inline?: boolean;
  readonly marks?: readonly string[] | '_';
  readonly type: string;
  readonly void?: boolean;
}

export interface CompiledSchema {
  readonly isInline: (type: string) => boolean;
  readonly isVoid: (type: string) => boolean;
  readonly nodes: ReadonlyMap<string, NodeSchema>;
}

export function compileSchema(defs: readonly NodeSchema[]): CompiledSchema {
  const map = new Map<string, NodeSchema>();
  for (const def of defs) {
    map.set(def.type, def);
  }
  return {
    isInline: (type) => map.get(type)?.inline === true,
    isVoid: (type) => map.get(type)?.void === true,
    nodes: map,
  };
}

export interface Slice {
  readonly fragment: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
}

export function extractSlice(
  children: readonly Descendant[],
  start: Point,
  end: Point
): Slice {
  const startBlock = start.path[0] ?? 0;
  const endBlock = end.path[0] ?? startBlock;
  if (startBlock === endBlock) {
    const leaf = getNodeAt(children, start.path);
    if (leaf && isTextNode(leaf)) {
      const from = Math.min(start.offset, end.offset);
      const to = Math.max(start.offset, end.offset);
      return {
        fragment: [{ ...leaf, text: leaf.text.slice(from, to) }],
        openEnd: 0,
        openStart: 0,
      };
    }
  }
  const blocks: Descendant[] = [];
  for (let i = startBlock; i <= endBlock && i < children.length; i += 1) {
    const block = cloneValue(children[i]);
    if (isElementNode(block) && block.children.length > 0) {
      if (i === startBlock) {
        const first = block.children[0];
        if (isTextNode(first)) {
          (block.children as TextNode[])[0] = {
            ...first,
            text: first.text.slice(start.offset),
          };
        }
      }
      if (i === endBlock) {
        const lastIdx = block.children.length - 1;
        const last = block.children[lastIdx];
        if (isTextNode(last)) {
          (block.children as TextNode[])[lastIdx] = {
            ...last,
            text: last.text.slice(0, end.offset),
          };
        }
      }
    }
    blocks.push(block);
  }
  return {
    fragment: blocks,
    openEnd: blocks.length > 1 ? 1 : 0,
    openStart: blocks.length > 1 ? 1 : 0,
  };
}

// Ensures every element has at least one child leaf and inline/void invariants hold.
export function normalizeChildren(
  children: readonly Descendant[],
  schema?: CompiledSchema
): Descendant[] {
  if (children.length === 0) {
    return [{ children: [{ text: '' }], type: 'paragraph' }];
  }
  const out: Descendant[] = [];
  for (const node of children) {
    if (isTextNode(node)) {
      out.push(node);
      continue;
    }
    const el = node;
    if (schema?.isVoid(el.type)) {
      out.push({
        ...el,
        children:
          el.children.length === 1 && isTextNode(el.children[0])
            ? el.children
            : [{ text: '' }],
      });
      continue;
    }
    const nextKids: Descendant[] = [];
    for (let j = 0; j < el.children.length; j += 1) {
      const child = el.children[j];
      if (isElementNode(child) && schema?.isInline(child.type)) {
        // Ensure surrounding text leaves around inline elements for caret landing.
        if (nextKids.length === 0 || !isTextNode(nextKids.at(-1))) {
          nextKids.push({ text: '' });
        }
        nextKids.push(child);
        if (j + 1 >= el.children.length || !isTextNode(el.children[j + 1])) {
          nextKids.push({ text: '' });
        }
      } else {
        nextKids.push(child);
      }
    }
    out.push({
      ...el,
      children: nextKids.length > 0 ? nextKids : [{ text: '' }],
    });
  }
  return out;
}

export function clampPathToVoid(
  children: readonly Descendant[],
  path: Path,
  schema: CompiledSchema
): Path {
  for (let depth = 1; depth <= path.length; depth += 1) {
    const sub = path.slice(0, depth);
    const node = getNodeAt(children, sub);
    if (node && isElementNode(node) && schema.isVoid(node.type)) {
      return [...sub, 0];
    }
  }
  return path;
}
