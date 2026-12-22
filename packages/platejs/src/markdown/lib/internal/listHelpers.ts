import { nanoid } from 'nanoid';

import { isElementNode } from '../../../core';
import {
  type Descendant,
  type EditorDocumentValue,
  type ElementNode,
  type PluginFormatModelView,
  type PluginFormatRegistry,
  PLUGINS,
  readNamedRootChildren,
  type RootKey,
} from './coreCompat';
import { groupMarkdownInlineRuns } from './markdownParagraph';

const LIST_TYPES = ['bulleted', 'numbered', 'task'] as const;
export type ListType = (typeof LIST_TYPES)[number];

export interface ListElement extends ElementNode {
  checked?: boolean;
  indent?: number;
  listId?: string;
  listLevels?: unknown;
  listRestart?: number;
  listStart?: number;
  listStyle?: string;
  listType?: ListType;
}

const createListId = (): string => nanoid(10);

export const isListType = (value: unknown): value is ListType =>
  value === 'bulleted' || value === 'numbered' || value === 'task';

const isListOrdinal = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value);

const isListItem = (node: unknown): node is ListElement =>
  isElementNode(node) && isListType(node.listType);

export const listItemDepth = (node: Readonly<ElementNode>): number => {
  const indent =
    'indent' in node &&
    typeof node.indent === 'number' &&
    Number.isInteger(node.indent) &&
    node.indent >= 1
      ? node.indent
      : 1;
  return indent;
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

export const sameUpToListIds = (
  a: readonly Descendant[],
  b: readonly Descendant[]
): boolean => {
  const forward = new Map<string, string>();
  const backward = new Map<string, string>();
  const same = (left: unknown, right: unknown, key?: string): boolean => {
    if (
      key === 'listId' &&
      typeof left === 'string' &&
      typeof right === 'string'
    ) {
      if (
        (forward.get(left) ?? right) !== right ||
        (backward.get(right) ?? left) !== left
      ) {
        return false;
      }
      forward.set(left, right);
      backward.set(right, left);

      return true;
    }
    if (!isRecord(left) || !isRecord(right)) return left === right;
    const keys = Object.keys(left);

    return (
      Array.isArray(left) === Array.isArray(right) &&
      keys.length === Object.keys(right).length &&
      keys.every(
        (name) =>
          Object.hasOwn(right, name) && same(left[name], right[name], name)
      )
    );
  };

  return same(a, b);
};

export const ownsMarkdownListType = (
  schemaView: Pick<PluginFormatModelView, 'property'>,
  blockType: string,
  listTypePropertyId: string | null | undefined
): boolean => {
  if (!listTypePropertyId) return false;

  return (
    schemaView.property({
      key: 'listType',
      placement: 'element',
      type: blockType,
    })?.id === listTypePropertyId
  );
};

const getDocumentRootChildren = (
  document: EditorDocumentValue,
  root: RootKey
): readonly Descendant[] => {
  if (root === 'main' || !document.roots) return document.children;
  return readNamedRootChildren(document.roots, root) ?? document.children;
};

/**
 * Compute the 1-based list ordinal for a numbered list item within a flat
 * sibling block sequence (respecting `listId`, `indent`, `listStart`,
 * `listRestart`, and nested sub-list boundaries).
 */
export const getDocumentListOrdinal = (
  document: EditorDocumentValue,
  root: RootKey,
  target: ElementNode
): number | undefined => {
  if (target.listType !== 'numbered') return undefined;

  const findInSiblings = (
    siblings: readonly Descendant[]
  ): number | undefined => {
    let foundIndex = -1;
    for (let i = 0; i < siblings.length; i += 1) {
      const child = siblings[i];
      if (child === target) {
        foundIndex = i;
        break;
      }
    }
    if (foundIndex === -1) {
      for (const child of siblings) {
        if (isElementNode(child)) {
          const nested = findInSiblings(child.children);
          if (nested !== undefined) return nested;
        }
      }
      return undefined;
    }

    // Track per-(listId, depth) counters across the sibling sequence.
    // A default-listId run resets when broken by a non-list block or a
    // different listType at the same depth; explicit listIds continue across
    // non-list blocks while resetting deeper depths when a shallower item appears.
    const countsById = new Map<string, Map<number, number>>();
    const activeDefaultDepths = new Map<
      number,
      { listType: ListType; count: number }
    >();

    for (let i = 0; i <= foundIndex; i += 1) {
      const node = siblings[i];
      if (!isElementNode(node)) {
        activeDefaultDepths.clear();
        continue;
      }
      if (!isListItem(node)) {
        const nodeIndent =
          'indent' in node && typeof node.indent === 'number' ? node.indent : 0;
        if (nodeIndent <= 0) {
          activeDefaultDepths.clear();
        } else {
          for (const d of [...activeDefaultDepths.keys()]) {
            if (d >= nodeIndent) activeDefaultDepths.delete(d);
          }
        }
        continue;
      }

      const depth = listItemDepth(node);
      const explicitListId =
        typeof node.listId === 'string' && node.listId.length > 0
          ? node.listId
          : undefined;
      let ordinal: number;

      if (explicitListId === undefined) {
        for (const d of [...activeDefaultDepths.keys()]) {
          if (d > depth) activeDefaultDepths.delete(d);
        }
        const prev = activeDefaultDepths.get(depth);
        if (node.listType === 'numbered') {
          if (isListOrdinal(node.listRestart)) {
            ordinal = node.listRestart;
          } else if (
            isListOrdinal(node.listStart) &&
            (!prev || prev.listType !== 'numbered')
          ) {
            ordinal = node.listStart;
          } else if (prev && prev.listType === 'numbered') {
            ordinal = prev.count + 1;
          } else {
            ordinal = isListOrdinal(node.listStart) ? node.listStart : 1;
          }
          activeDefaultDepths.set(depth, {
            count: ordinal,
            listType: 'numbered',
          });
        } else {
          ordinal = 1;
          if (node.listType) {
            activeDefaultDepths.set(depth, {
              count: 1,
              listType: node.listType,
            });
          }
        }
      } else {
        activeDefaultDepths.clear();
        let lane = countsById.get(explicitListId);
        if (!lane) {
          lane = new Map();
          countsById.set(explicitListId, lane);
        }
        for (const d of [...lane.keys()]) {
          if (d > depth) lane.delete(d);
        }
        if (node.listType === 'numbered') {
          const prevCount = lane.get(depth);
          if (isListOrdinal(node.listRestart)) {
            ordinal = node.listRestart;
          } else if (prevCount !== undefined) {
            ordinal = prevCount + 1;
          } else {
            ordinal = isListOrdinal(node.listStart) ? node.listStart : 1;
          }
          lane.set(depth, ordinal);
        } else {
          ordinal = 1;
          lane.delete(depth);
        }
      }

      if (i === foundIndex) {
        return node.listType === 'numbered' ? ordinal : undefined;
      }
    }
    return undefined;
  };

  return findInSiblings(getDocumentRootChildren(document, root));
};

const isTextBlockElement = (
  block: ElementNode,
  schemaView: Pick<PluginFormatModelView, 'element'>
): boolean => {
  const desc = schemaView.element(block.type);
  if (desc?.behavior?.void || desc?.behavior?.object) return false;
  if (block.children.length === 0) return false;
  return block.children.every((child) => {
    if (!isElementNode(child)) return true;
    const childDesc = schemaView.element(child.type);
    return Boolean(childDesc?.behavior?.inline);
  });
};

type MdastListChild = { type: string };

type MdastListNode<TChild extends MdastListChild = MdastListChild> = {
  children: Array<{
    checked?: boolean | null;
    children: TChild[];
  }>;
  ordered?: boolean | null;
  start?: number | null;
  type: 'list';
};

export const decodeListMarkdown = <TChild extends MdastListChild>(
  {
    decode,
    isInline,
    node,
    registry,
    report,
    schema: schemaView,
  }: {
    decode: (children: readonly TChild[]) => Descendant[];
    isInline: (child: ElementNode) => boolean;
    node: MdastListNode<TChild>;
    registry: Pick<PluginFormatRegistry, 'type'>;
    report: (diagnostic: Record<string, unknown>) => void;
    schema: PluginFormatModelView;
  },
  listPropertyIds?: Readonly<
    Partial<Record<'checked' | 'listId' | 'listStart' | 'listType', string>>
  >
): ElementNode[] => {
  const type = registry.type(PLUGINS.paragraph);

  if (!type) {
    throw new Error('List Markdown decoding requires paragraphs.');
  }

  const reported = new Set<string>();
  const reportOnce = (loss: string, diagnostic: Record<string, unknown>) => {
    if (reported.has(loss)) return;
    reported.add(loss);
    report(diagnostic);
  };
  const fits = (key: string, blockType: string) => {
    const resolved = schemaView.property({
      key,
      placement: 'element',
      type: blockType,
    });

    if (!resolved) return false;
    const ownedId =
      listPropertyIds && Object.hasOwn(listPropertyIds, key)
        ? listPropertyIds[key as keyof typeof listPropertyIds]
        : undefined;

    return ownedId === undefined || resolved.id === ownedId;
  };
  const toBlocks = (nodes: readonly Descendant[]) =>
    groupMarkdownInlineRuns(nodes, {
      isBlock: (child) => !isInline(child),
      paragraphType: type,
    });
  const withAllowedProperties = (
    block: ElementNode,
    properties: Readonly<Record<string, unknown>>
  ): ElementNode => ({
    ...block,
    ...Object.fromEntries(
      Object.entries(properties).filter(([key]) => {
        if (fits(key, block.type)) return true;
        reportOnce(`${key}:${block.type}`, {
          key,
          message: `List Markdown omitted property "${key}" on "${block.type}": the schema does not allow it.`,
        });

        return false;
      })
    ),
  });
  const toItem = (
    block: ElementNode,
    indent: number,
    listProperties: Readonly<Record<string, unknown>>
  ): ElementNode => {
    const properties = { indent, ...listProperties };

    if (block.type === type || fits('listType', block.type)) {
      return withAllowedProperties(block, properties);
    }

    if (isTextBlockElement(block, schemaView)) {
      reportOnce(`item:${block.type}`, {
        action: 'replaced',
        kind: 'element',
        message: `List Markdown replaced "${block.type}" with "${type}": the list cannot hold it.`,
        nodeType: node.type,
      });

      return withAllowedProperties(
        { children: block.children, type },
        properties
      );
    }
    reportOnce(`item:${block.type}`, {
      action: 'unwrapped',
      kind: 'element',
      message: `List Markdown unwrapped "${block.type}" from its list item: the list cannot hold it.`,
      nodeType: node.type,
    });

    return indent > 1 ? withAllowedProperties(block, { indent }) : block;
  };
  const parseList = (
    list: MdastListNode<TChild>,
    indent: number,
    listId: string
  ): ElementNode[] => {
    const items: ElementNode[] = [];
    const ordered = Boolean(list.ordered);
    const start = list.start ?? 1;
    let pendingStart = ordered && start !== 1 ? start : undefined;

    list.children.forEach((listItem) => {
      const { checked } = listItem;
      const task = typeof checked === 'boolean';
      const listType: ListType = task
        ? 'task'
        : ordered
          ? 'numbered'
          : 'bulleted';

      const [first, ...rest] = listItem.children;
      const opensWithList = first?.type === 'list';
      const nested = opensWithList ? listItem.children : rest;
      const [head = { children: [{ text: '' }], type }, ...continuation] =
        first && !opensWithList ? toBlocks(decode([first])) : [];

      const built = toItem(head, indent, {
        ...(task ? { checked } : {}),
        listId,
        listType,
        ...(pendingStart !== undefined ? { listStart: pendingStart } : {}),
      });

      if (pendingStart !== undefined && built.listType !== undefined) {
        pendingStart = undefined;
      }
      items.push(built);
      continuation.forEach((block) => {
        items.push(withAllowedProperties(block, { indent: indent + 1 }));
      });

      let sublists = 0;

      nested.forEach((child) => {
        if (child.type === 'list') {
          sublists += 1;
          items.push(
            ...parseList(
              child as unknown as MdastListNode<TChild>,
              indent + 1,
              sublists === 1 ? listId : createListId()
            )
          );
          return;
        }

        toBlocks(decode([child])).forEach((block) => {
          items.push(withAllowedProperties(block, { indent: indent + 1 }));
        });
      });
    });

    return items;
  };

  return parseList(node, 1, createListId());
};
