import { cloneValue, getNodeAt, pathCompare, pathEquals } from './clone';
import type { Descendant, Path, Point } from './types';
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
  readonly isInline: (type: string) => boolean;
  readonly isVoid: (type: string) => boolean;
  readonly nodes: ReadonlyMap<string, NodeSchema>;
}

/** Compiles node schema definitions into an O(1) CompiledSchema lookup. */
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
  from: Point,
  to: Point
): Descendant[] {
  const depth = prefix.length;
  const startIdx = from.path[depth];
  const endIdx = to.path[depth];
  if (startIdx === undefined || endIdx === undefined) return [];

  const out: Descendant[] = [];
  const lo = Math.max(0, startIdx);
  const hi = Math.min(nodes.length - 1, endIdx);

  for (let i = lo; i <= hi; i += 1) {
    const node = nodes[i];
    const curPath = [...prefix, i];
    const isStart = i === startIdx;
    const isEnd = i === endIdx;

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

    // Recursively slice start/end boundary elements
    const subFrom: Point = isStart
      ? from
      : { offset: 0, path: [...curPath, 0] };
    const lastChildIdx = Math.max(0, node.children.length - 1);
    const lastChild = node.children[lastChildIdx];
    const subTo: Point = isEnd
      ? to
      : {
          offset:
            lastChild && isTextNode(lastChild) ? lastChild.text.length : 0,
          path: [...curPath, lastChildIdx],
        };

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
  const crossBlock = from.path[0] !== to.path[0];
  return {
    fragment,
    openEnd: crossBlock ? 1 : 0,
    openStart: crossBlock ? 1 : 0,
  };
}

// Ensures every element has at least one child leaf and inline/void invariants hold.
/** Ensures elements maintain non-empty leaves and inline boundary text nodes. */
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
