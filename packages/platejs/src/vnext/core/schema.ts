import { cloneValue, getNodeAt, pathCompare, pathEquals } from './clone';
import type { Descendant, ElementNode, Path, Point } from './types';
import { isElementNode, isTextNode } from './types';

/** Schema descriptor declaring content rules, inline, void, and allowed marks. */
export interface NodeSchema {
  readonly content?: string;
  readonly contentRoots?: readonly string[];
  readonly group?: string;
  readonly inline?: boolean;
  readonly marks?: readonly string[] | '_';
  readonly type: string;
  readonly void?: boolean;
}

/** Compiled lookup table for inline and void node classifications. */
export interface CompiledSchema {
  readonly allowsElementType: (
    parentType: string,
    childType: string
  ) => boolean;
  readonly canInsert: (parentType: string, childType: string) => boolean;
  readonly canPlace: (nodes: any, options?: Record<string, unknown>) => boolean;
  readonly canWrap: (
    wrapperType: string | ElementNode | Record<string, unknown>,
    childType?: any
  ) => boolean;
  readonly createDefaultChild: (...args: any[]) => any;
  readonly element: (...args: any[]) => any;
  readonly getVocabulary: (...args: any[]) => any;
  readonly identity: any;
  readonly isBlock: (node: ElementNode | string) => boolean;
  readonly isBlockContent: (...args: any[]) => boolean;
  readonly isInline: (type: ElementNode | string) => boolean;
  readonly isVoid: (type: ElementNode | string) => boolean;
  readonly nodes: ReadonlyMap<string, NodeSchema>;
  readonly property: (...args: any[]) => any;
  readonly [key: string]: unknown;
}

/** Compiles node schema definitions into an O(1) CompiledSchema lookup. */
export function compileSchema(defs: readonly NodeSchema[]): CompiledSchema {
  const map = new Map<string, NodeSchema>();
  for (const def of defs) {
    map.set(def.type, def);
  }
  const typeOf = (input: ElementNode | string): string =>
    typeof input === 'string' ? input : input.type;
  return {
    allowsElementType: () => true,
    canInsert: () => true,
    canPlace: () => true,
    canWrap: () => true,
    createDefaultChild: () => ({ children: [{ text: '' }], type: 'paragraph' }),
    element: (type: string) => map.get(type),
    getVocabulary: () => undefined,
    identity: {},
    isBlock: (input) => map.get(typeOf(input))?.inline !== true,
    isBlockContent: () => true,
    isInline: (input) => map.get(typeOf(input))?.inline === true,
    isVoid: (input) => map.get(typeOf(input))?.void === true,
    nodes: map,
    property: () => undefined,
  };
}

/** Extracted document fragment with open start and end depths for clipboard ops. */
export interface Slice {
  readonly fragment: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
}

function comparePoints(a: Point, b: Point): -1 | 0 | 1 {
  const cmp = pathCompare(a.path, b.path);
  if (cmp !== 0) return cmp;
  if (a.offset < b.offset) return -1;
  if (a.offset > b.offset) return 1;
  return 0;
}

function sliceNodesRange(
  nodes: readonly Descendant[],
  prefix: Path,
  from: Point | null,
  to: Point | null
): Descendant[] {
  if (nodes.length === 0) return [];
  const depth = prefix.length;
  const startIdx = from ? from.path[depth] : 0;
  const endIdx = to ? to.path[depth] : nodes.length - 1;
  if (startIdx === undefined || endIdx === undefined) return [];

  const out: Descendant[] = [];
  const lo = Math.max(0, startIdx);
  const hi = Math.min(nodes.length - 1, endIdx);

  for (let i = lo; i <= hi; i += 1) {
    const node = nodes[i];
    const curPath = [...prefix, i];
    const isStart = from !== null && i === startIdx;
    const isEnd = to !== null && i === endIdx;

    if (isTextNode(node)) {
      const startOff =
        isStart && pathEquals(curPath, from.path) ? from.offset : 0;
      const endOff =
        isEnd && pathEquals(curPath, to.path) ? to.offset : node.text.length;
      out.push({
        ...cloneValue(node),
        text: node.text.slice(startOff, endOff),
      });
      continue;
    }

    if (!isStart && !isEnd) {
      out.push(cloneValue(node));
      continue;
    }

    // Pass null on unbounded edge so nested subtrees (blockquote > p, inline links) stay completely intact.
    const subFrom: Point | null =
      isStart && from.path.length > curPath.length ? from : null;
    const subTo: Point | null =
      isEnd && to.path.length > curPath.length ? to : null;

    const slicedChildren = sliceNodesRange(
      node.children,
      curPath,
      subFrom,
      subTo
    );
    out.push({
      ...cloneValue(node),
      children: slicedChildren.length > 0 ? slicedChildren : [{ text: '' }],
    });
  }

  return out;
}

/** Extracts a normalized document Slice between two document points. */
export function extractSlice(
  children: readonly Descendant[],
  start: Point,
  end: Point
): Slice {
  const [from, to] =
    comparePoints(start, end) <= 0 ? [start, end] : [end, start];

  // Single-leaf fast lane
  if (pathEquals(from.path, to.path)) {
    const leaf = getNodeAt(children, from.path);
    if (leaf && isTextNode(leaf)) {
      return {
        fragment: [
          {
            ...cloneValue(leaf),
            text: leaf.text.slice(from.offset, to.offset),
          },
        ],
        openEnd: 0,
        openStart: 0,
      };
    }
  }

  const fragment = sliceNodesRange(children, [], from, to);
  let lcaDepth = 0;
  while (
    lcaDepth < from.path.length - 1 &&
    lcaDepth < to.path.length - 1 &&
    from.path[lcaDepth] === to.path[lcaDepth]
  ) {
    lcaDepth += 1;
  }
  const openStart = Math.max(0, from.path.length - lcaDepth - 1);
  const openEnd = Math.max(0, to.path.length - lcaDepth - 1);
  return {
    fragment,
    openEnd,
    openStart,
  };
}

function normalizeElementChildren(
  nodes: readonly Descendant[],
  schema?: CompiledSchema
): Descendant[] {
  const out: Descendant[] = [];
  for (let j = 0; j < nodes.length; j += 1) {
    const child = nodes[j];
    if (isTextNode(child)) {
      out.push(child);
      continue;
    }
    const normalizedChild = schema?.isVoid(child.type)
      ? {
          ...child,
          children:
            child.children.length === 1 && isTextNode(child.children[0])
              ? child.children
              : [{ text: '' }],
        }
      : {
          ...child,
          children: normalizeElementChildren(child.children, schema),
        };
    if (schema?.isInline(child.type)) {
      if (out.length === 0 || !isTextNode(out.at(-1))) {
        out.push({ text: '' });
      }
      out.push(normalizedChild);
      if (j + 1 >= nodes.length || !isTextNode(nodes[j + 1])) {
        out.push({ text: '' });
      }
    } else {
      out.push(normalizedChild);
    }
  }
  return out.length > 0 ? out : [{ text: '' }];
}

// Ensures every element recursively has at least one child leaf and inline/void invariants hold.
/** Ensures elements maintain non-empty leaves and inline boundary text nodes. */
export function normalizeChildren(
  children: readonly Descendant[],
  schema?: CompiledSchema
): Descendant[] {
  if (children.length === 0) {
    return [{ children: [{ text: '' }], type: 'paragraph' }];
  }
  return normalizeElementChildren(children, schema);
}

/** Clamps a descendant path to the first child leaf of an enclosing void node. */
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
