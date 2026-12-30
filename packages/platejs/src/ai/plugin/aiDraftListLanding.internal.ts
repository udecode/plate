import {
  type Editor,
  type ElementNode,
  hasPlugin,
  isElementNode,
  type NodeJSON,
  pluginElementType,
  type Reader,
  valueOf,
} from '../../core';
import {
  type IndexPath as Path,
  nodeAtDocPath,
  pathParent,
} from './aiTree.internal';

export const getParagraphType = (editor: Editor): string => {
  const type = pluginElementType(editor, 'paragraph');
  return typeof type === 'string' && type.length > 0 ? type : 'paragraph';
};

export const getHeadingType = (editor: Editor): string | undefined => {
  if (!hasPlugin(editor, 'heading')) return undefined;
  const type = pluginElementType(editor, 'heading');
  return typeof type === 'string' && type.length > 0 ? type : undefined;
};

export const isListItem = (
  node: unknown
): node is ElementNode &
  (Readonly<{ listType: string }> | Readonly<{ listStyleType: string }>) =>
  isElementNode(node) &&
  (typeof node.listType === 'string' ||
    typeof (node as { readonly listStyleType?: unknown }).listStyleType ===
      'string');

const listItemDepth = (node: ElementNode): number =>
  typeof node.indent === 'number' &&
  Number.isFinite(node.indent) &&
  node.indent > 0
    ? Math.floor(node.indent)
    : 1;

const listStyleOf = (node: ElementNode): string | undefined => {
  const raw =
    (node as { readonly listStyleType?: unknown }).listStyleType ??
    node.listType;
  return typeof raw === 'string' ? raw : undefined;
};

const listTypeOf = (node: ElementNode): string | undefined => {
  if (typeof node.listType === 'string') return node.listType;
  const style = (node as { readonly listStyleType?: unknown }).listStyleType;
  if (typeof style !== 'string') return undefined;
  if (
    style === 'disc' ||
    style === 'circle' ||
    style === 'square' ||
    style === 'bulleted'
  ) {
    return 'bulleted';
  }
  if (style === 'todo' || style === 'task') return 'todo';
  return 'numbered';
};

let freshListSeq = 0;
const createFreshListId = (): string => {
  freshListSeq += 1;
  return `ai_list_${freshListSeq.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
};

export type NodeReader =
  | Reader
  | Readonly<{
      children?: (root?: string) => readonly NodeJSON[];
      nodes: Readonly<{
        children?: (at: Path) => readonly NodeJSON[];
        get: (
          at?: Path,
          options?: Record<string, unknown>
        ) => readonly [NodeJSON, Path] | undefined;
      }>;
    }>;

const isCoreReader = (value: NodeReader): value is Reader =>
  typeof value === 'object' &&
  value !== null &&
  ('doc' in value || 'state' in value);

const readNodeChildren = (state: NodeReader, at: Path): readonly NodeJSON[] => {
  if (isCoreReader(state)) {
    const doc = valueOf(state);
    if (at.length === 0) return doc.children;
    const node = nodeAtDocPath(doc, at);
    return node && isElementNode(node) ? node.children : [];
  }
  const bag = state;
  if (typeof bag.nodes.children === 'function') {
    return bag.nodes.children(at);
  }
  if (at.length === 0) {
    return typeof bag.children === 'function' ? bag.children() : [];
  }
  const entry = bag.nodes.get(at);
  return entry && isElementNode(entry[0]) ? entry[0].children : [];
};

export type ListLanding =
  | Readonly<{
      block: ElementNode | undefined;
      kind: 'kept' | 'replaced';
    }>
  | Readonly<{
      kind: 'line';
      line: readonly [ElementNode, Path];
    }>;

export const landListContent = <N extends NodeJSON>(
  state: NodeReader,
  content: readonly N[],
  landing: ListLanding,
  {
    headingType,
    placement,
  }: Readonly<{
    headingType: string | undefined;
    placement: 'land' | 'move' | 'paste';
  }>
): ReadonlyArray<ElementNode | N> => {
  const sourceOf = (node: ElementNode) =>
    typeof node.listId === 'string' ? node.listId : '';
  const heads = new Map<string, ElementNode>();
  let first: ElementNode | undefined;
  const scan = (nodes: readonly NodeJSON[], top: boolean) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (isListItem(node)) {
        const source = sourceOf(node);
        if (!heads.has(source)) heads.set(source, node);
        if (top) first ??= node;
      }
      scan(node.children, false);
    }
  };
  scan(content, true);

  const into = landing.kind === 'line' ? landing.line[0] : landing.block;
  const land = placement === 'land';
  const shift = land && into && isListItem(into) ? listItemDepth(into) - 1 : 0;

  if (heads.size === 0 && shift === 0) return content;

  const joinedSource = first ? sourceOf(first) : undefined;
  let anchor: ElementNode | undefined;

  const isCompatibleList = (
    candidate: ElementNode,
    target: ElementNode
  ): boolean => {
    if (!isListItem(candidate)) return false;
    const candType = listTypeOf(candidate);
    const targetType = listTypeOf(target);
    if (candType !== targetType) return false;
    const targetHeading =
      headingType !== undefined && target.type === headingType;
    const candHeading =
      headingType !== undefined && candidate.type === headingType;
    if (targetHeading !== candHeading) return false;
    if (land) {
      const candStyle = listStyleOf(candidate);
      const targetStyle = listStyleOf(target);
      if (candStyle && targetStyle && candStyle !== targetStyle) return false;
    }
    return true;
  };

  if (first) {
    if (landing.kind === 'line') {
      const linePath = landing.line[1];
      const parentPath = linePath.length > 0 ? pathParent(linePath) : [];
      const lineIdx = linePath.at(-1) ?? 0;
      const siblings = readNodeChildren(state, parentPath);
      for (let i = lineIdx - 1; i >= 0 && lineIdx - i <= 64; i -= 1) {
        const sib = siblings[i];
        if (!sib || !isElementNode(sib) || !isListItem(sib)) break;
        if (isCompatibleList(sib, first)) {
          anchor = sib;
          break;
        }
      }
    } else if (into && isCompatibleList(into, first)) {
      anchor = into;
    }
  }

  const joinedListId =
    anchor && typeof anchor.listId === 'string' ? anchor.listId : undefined;
  const joinedLevels =
    anchor && anchor.listLevels !== undefined ? anchor.listLevels : undefined;

  const fresh = new Map(
    [...heads.keys()].map((source) => [source, createFreshListId()])
  );

  const landElement = (node: ElementNode, top: boolean): ElementNode => {
    const children = node.children.map((child) =>
      isElementNode(child) ? landElement(child, false) : child
    );
    if (!isListItem(node)) {
      return { ...node, children };
    }
    const source = sourceOf(node);
    const nextIndent = Math.max(1, listItemDepth(node) + (top ? shift : 0));
    const isJoined = anchor !== undefined && source === joinedSource;
    const nextListId = isJoined ? joinedListId : fresh.get(source);
    const next: Record<string, unknown> = {
      ...node,
      children,
      indent: nextIndent,
    };
    if (nextListId !== undefined) {
      next.listId = nextListId;
    } else {
      delete next.listId;
    }
    if (isJoined && joinedLevels !== undefined) {
      next.listLevels = joinedLevels;
    }
    return next as ElementNode;
  };

  return content.map((node) =>
    isElementNode(node) ? landElement(node, true) : node
  );
};
