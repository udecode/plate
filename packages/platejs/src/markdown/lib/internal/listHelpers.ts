import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type RootKey,
} from '../../../core';
import type { EditorDocumentValue } from '../types';
import type { SerializeMdContext } from './conversionTypes';
import type { MarkdownSchemaView } from './markdownHost';

const LIST_TYPES = ['bulleted', 'numbered', 'task'] as const;
export type ListType = (typeof LIST_TYPES)[number];

interface ListElement extends ElementNode {
  checked?: boolean;
  indent?: number;
  listId?: string;
  listLevels?: unknown;
  listRestart?: number;
  listStart?: number;
  listStyle?: string;
  listType?: ListType;
}

export type SerializableListElement = ListElement & {
  listType: ListType;
};

const isListType = (value: unknown): value is ListType =>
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

const ownsMarkdownListType = (
  schemaView: Pick<MarkdownSchemaView, 'property'>,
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
  return Object.hasOwn(document.roots, root)
    ? (document.roots[root] ?? document.children)
    : document.children;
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

export const isListElement = (
  node: Descendant | undefined,
  options: Pick<SerializeMdContext, 'mappings' | 'state'>
): node is SerializableListElement =>
  !!node &&
  !isTextNode(node) &&
  isListType(node.listType) &&
  ownsMarkdownListType(
    options.state.schema,
    node.type,
    options.mappings.listTypePropertyId
  );

export const getSerializableListStyle = (
  node: Pick<SerializableListElement, 'listStyle' | 'listType'>
) =>
  (node.listType === 'numbered' && node.listStyle === 'decimal') ||
  (node.listType === 'bulleted' && node.listStyle === 'disc')
    ? undefined
    : node.listStyle;

export const isSameMarkdownList = (
  a: Pick<SerializableListElement, 'listId' | 'listStyle' | 'listType'>,
  b: Pick<SerializableListElement, 'listId' | 'listStyle' | 'listType'>
) =>
  a.listId === b.listId &&
  (a.listType === 'numbered') === (b.listType === 'numbered') &&
  getSerializableListStyle(a) === getSerializableListStyle(b);
