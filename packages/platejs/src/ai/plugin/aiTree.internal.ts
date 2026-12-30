import {
  type Block,
  chainAt,
  type DocumentJSON,
  type Editor,
  type EditorState,
  elementOf,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  point,
  type Point,
  type Reader,
  type Selection,
  span,
  type Span,
  stateOf,
  type TextNode,
  type Transaction,
  widthOf,
} from '../../core';
import { selectionRoot } from '../../core/tree-selection';

export type IndexPath = readonly number[];

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const isSafeObjectKey = (key: string): boolean => !UNSAFE_KEYS.has(key);

export const normalizeRoot = (root?: string | null): string | undefined =>
  root && root !== 'main' ? root : undefined;

export const isSpan = (target: unknown): target is Span =>
  typeof target === 'object' &&
  target !== null &&
  'anchor' in target &&
  'focus' in target &&
  typeof (target as { anchor: unknown }).anchor === 'object' &&
  (target as { anchor: unknown }).anchor !== null &&
  'pos' in (target as { anchor: object }).anchor;

export const selectionRootOf = (
  target: Selection | Span | Point | null | undefined
): string | undefined => {
  if (!target) return undefined;
  if ('pos' in target) return normalizeRoot(target.root);
  if (isSpan(target)) {
    return normalizeRoot(selectionRoot(target));
  }
  if (target.kind === 'text') {
    return normalizeRoot(selectionRoot(target.range));
  }
  if (target.kind === 'multi-range') {
    const primary = target.ranges[target.primary];
    return primary ? normalizeRoot(selectionRoot(primary)) : undefined;
  }
  return undefined;
};

export const isTx = (target: Editor | Transaction): target is Transaction =>
  'step' in target && 'start' in target;

export const isLiveEditor = (target: unknown): target is Editor =>
  typeof target === 'object' &&
  target !== null &&
  'doc' in target &&
  'update' in target &&
  'updateResult' in target &&
  'state' in target;

export const isElementType = (
  node: unknown,
  type: string
): node is ElementNode => isElementNode(node) && node.type === type;

export const isVoidElement = (state: EditorState, node: NodeJSON): boolean =>
  isElementNode(node) && Boolean(state.schema.nodes[node.type]?.void);

export const isInlineElement = (state: EditorState, node: NodeJSON): boolean =>
  isElementNode(node) && Boolean(state.schema.nodes[node.type]?.inline);

export const isNodeSelection = (
  sel: Selection | null | undefined
): sel is Extract<Selection, { kind: 'node' }> => sel?.kind === 'node';

export const sameJsonValue = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (
    typeof left !== 'object' ||
    typeof right !== 'object' ||
    left === null ||
    right === null
  ) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      if (!sameJsonValue(left[i], right[i])) return false;
    }
    return true;
  }
  const l = left as Record<string, unknown>;
  const r = right as Record<string, unknown>;
  const lKeys = Object.keys(l).filter((k) => l[k] !== undefined);
  const rKeys = Object.keys(r).filter((k) => r[k] !== undefined);
  if (lKeys.length !== rKeys.length) return false;
  for (const key of lKeys) {
    if (!Object.hasOwn(r, key) || !sameJsonValue(l[key], r[key])) {
      return false;
    }
  }
  return true;
};

export const cloneJsonValue = <T>(value: T): T => {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonValue(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!isSafeObjectKey(key) || entry === undefined) continue;
    out[key] = cloneJsonValue(entry);
  }
  return out as T;
};

export const plainTextOfNode = (node: NodeJSON): string => {
  if (isTextNode(node)) return node.text;
  const { children } = node;
  if (children.length === 0) return '';
  const hasBlockChildren = children.every((child) => isElementNode(child));
  if (hasBlockChildren) {
    return children.map((child) => plainTextOfNode(child)).join('\n');
  }
  return children.map((child) => plainTextOfNode(child)).join('');
};

export const plainTextOfNodes = (nodes: readonly NodeJSON[]): string => {
  if (nodes.length === 0) return '';
  const allInline = nodes.every((n) => isTextNode(n));
  return nodes.map((node) => plainTextOfNode(node)).join(allInline ? '' : '\n');
};

export const pathEquals = (a: IndexPath, b: IndexPath): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

export const pathCompare = (a: IndexPath, b: IndexPath): number => {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = a[i] - b[i];
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
};

export const pathIsAncestor = (
  ancestor: IndexPath,
  descendant: IndexPath
): boolean => {
  if (ancestor.length >= descendant.length) return false;
  for (let i = 0; i < ancestor.length; i += 1) {
    if (ancestor[i] !== descendant[i]) return false;
  }
  return true;
};

export const pathParent = (path: IndexPath): number[] =>
  path.length > 0 ? path.slice(0, -1) : [];

export const pathNext = (path: IndexPath): number[] => {
  if (path.length === 0) return [];
  const next = [...path];
  next[next.length - 1] += 1;
  return next;
};

export const pointEquals = (a: Point, b: Point): boolean =>
  a.pos === b.pos && normalizeRoot(a.root) === normalizeRoot(b.root);

export const spanEquals = (a: Span, b: Span): boolean =>
  pointEquals(a.anchor, b.anchor) && pointEquals(a.focus, b.focus);

export const readRootChildrenFromDoc = (
  doc: DocumentJSON,
  root?: string
): readonly NodeJSON[] => {
  const normalized = normalizeRoot(root);
  if (!normalized) return doc.children;
  return doc.roots && Object.hasOwn(doc.roots, normalized)
    ? doc.roots[normalized]
    : [];
};

export const nodeAtDocPath = (
  doc: DocumentJSON,
  path: IndexPath,
  root?: string
): NodeJSON | null => {
  const children = readRootChildrenFromDoc(doc, root);
  if (path.length === 0) return null;
  let current: NodeJSON | undefined = children[path[0]];
  for (let i = 1; i < path.length; i += 1) {
    if (!current || !isElementNode(current)) return null;
    current = current.children[path[i]];
  }
  return current ?? null;
};

export const topLevelBlocks = (
  reader: Reader,
  root?: string
): readonly Block[] => {
  const state = stateOf(reader);
  const normalized = normalizeRoot(root);
  const size = state.doc.size(normalized);
  const blocks: Block[] = [];
  let pos = 0;
  while (pos < size) {
    let found: Block | null = null;
    for (const [key, at, node] of state.doc.nodes(
      span(pos, pos + 1, normalized)
    )) {
      if (at.pos === pos && isElementNode(node)) {
        found = elementOf(state, key);
        break;
      }
    }
    if (!found) {
      pos += 1;
      continue;
    }
    blocks.push(found);
    pos = found.end + 1;
  }
  return blocks;
};

const findElementAtExactPos = (
  state: EditorState,
  pos: number,
  root: string | undefined
): Block | null => {
  const size = state.doc.size(root);
  if (pos < 0 || pos >= size) return null;
  for (const [key, at, node] of state.doc.nodes(span(pos, pos + 1, root))) {
    if (at.pos === pos && isElementNode(node)) {
      return elementOf(state, key);
    }
  }
  return null;
};

export const blockAtPath = (
  reader: Reader,
  path: IndexPath,
  root?: string
): Block | null => {
  if (path.length === 0) return null;
  const state = stateOf(reader);
  const normalized = normalizeRoot(root);
  const tops = topLevelBlocks(state, normalized);
  let current: Block | null = tops[path[0]] ?? null;
  for (let depth = 1; depth < path.length; depth += 1) {
    if (!current) return null;
    const targetIdx = path[depth];
    if (targetIdx < 0 || targetIdx >= current.node.children.length) return null;
    let pos = current.start;
    for (let i = 0; i < targetIdx; i += 1) {
      pos += widthOf(state, current.node.children[i]);
    }
    const targetChild = current.node.children[targetIdx];
    if (!isElementNode(targetChild)) return null;
    current = findElementAtExactPos(state, pos, normalized);
  }
  return current;
};

export const nodeAtPath = (
  reader: Reader,
  path: IndexPath,
  root?: string
): NodeJSON | null => {
  if (path.length === 0) return null;
  const state = stateOf(reader);
  const normalized = normalizeRoot(root);
  if (path.length === 1) {
    return topLevelBlocks(state, normalized)[path[0]]?.node ?? null;
  }
  const parent = blockAtPath(state, path.slice(0, -1), normalized);
  if (!parent) return null;
  const lastIdx = path.at(-1);
  if (lastIdx === undefined) return null;
  return parent.node.children[lastIdx] ?? null;
};

export const pathOfBlock = (reader: Reader, block: Block): number[] => {
  const state = stateOf(reader);
  const normalized = normalizeRoot(block.root);
  const ancestors = chainAt(state, point(block.at, normalized));
  const chain = [...ancestors, block];
  const path: number[] = [];

  const tops = topLevelBlocks(state, normalized);
  const first = chain[0];
  const topIdx = tops.findIndex((b) => b.key === first.key);
  if (topIdx === -1) return [];
  path.push(topIdx);

  for (let i = 1; i < chain.length; i += 1) {
    const parent = chain[i - 1];
    const target = chain[i];
    let pos = parent.start;
    let matched = -1;
    for (let idx = 0; idx < parent.node.children.length; idx += 1) {
      if (pos === target.at) {
        matched = idx;
        break;
      }
      pos += widthOf(state, parent.node.children[idx]);
    }
    if (matched < 0) return [];
    path.push(matched);
  }
  return path;
};

export const pathOffsetOfPoint = (
  reader: Reader,
  at: Point
): Readonly<{ offset: number; path: number[] }> | null => {
  const state = stateOf(reader);
  const normalized = normalizeRoot(at.root);
  const chain = chainAt(state, point(at.pos, normalized));
  const innermost = chain.at(-1);
  if (!innermost) return null;
  const basePath = pathOfBlock(state, innermost);
  if (basePath.length === 0) return null;
  const { children } = innermost.node;
  if (children.length === 0) {
    return { offset: 0, path: [...basePath, 0] };
  }
  let pos = innermost.start;
  for (let idx = 0; idx < children.length; idx += 1) {
    const child = children[idx];
    const w = widthOf(state, child);
    if (at.pos <= pos + w) {
      if (isTextNode(child)) {
        return {
          offset: Math.max(0, Math.min(at.pos - pos, child.text.length)),
          path: [...basePath, idx],
        };
      }
      return { offset: 0, path: [...basePath, idx] };
    }
    pos += w;
  }
  const lastIdx = children.length - 1;
  const last = children[lastIdx];
  return {
    offset: isTextNode(last) ? last.text.length : 0,
    path: [...basePath, lastIdx],
  };
};

export const blocksByMatch = (
  reader: Reader,
  match: (node: ElementNode, block: Block) => boolean,
  root?: string
): readonly Block[] => {
  const state = stateOf(reader);
  const roots: ReadonlyArray<string | undefined> =
    root !== undefined
      ? [normalizeRoot(root)]
      : [undefined, ...state.doc.roots().filter((name) => name !== 'main')];
  const out: Block[] = [];
  const seen = new Set<NodeKey>();
  for (const currentRoot of roots) {
    const size = state.doc.size(currentRoot);
    if (size === 0) continue;
    for (const [key, , node] of state.doc.nodes(span(0, size, currentRoot))) {
      if (seen.has(key) || !isElementNode(node)) continue;
      seen.add(key);
      const blk = elementOf(state, key);
      if (blk && match(blk.node, blk)) {
        out.push(blk);
      }
    }
  }
  return out;
};

export const collectTextLeavesWithPositions = (
  state: EditorState,
  block: Block
): ReadonlyArray<
  Readonly<{ end: number; node: TextNode; pos: number; start: number }>
> => {
  const leaves: Array<
    Readonly<{ end: number; node: TextNode; pos: number; start: number }>
  > = [];
  let charOffset = 0;
  const walk = (nodes: readonly NodeJSON[], basePos: number): void => {
    let cur = basePos;
    for (const node of nodes) {
      const w = widthOf(state, node);
      if (isTextNode(node)) {
        const start = charOffset;
        charOffset += node.text.length;
        leaves.push({ end: charOffset, node, pos: cur, start });
      } else if (isElementNode(node) && !isVoidElement(state, node)) {
        walk(node.children, cur + 1);
      }
      cur += w;
    }
  };
  walk(block.node.children, block.start);
  return leaves;
};
