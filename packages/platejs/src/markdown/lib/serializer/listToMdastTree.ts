import { type ElementNode, isTextNode } from '../../../core';
import type { SerializeMdContext } from '../internal/conversionTypes';
import {
  getDocumentListOrdinal,
  getSerializableListStyle,
  isListElement,
  isSameMarkdownList,
  type SerializableListElement,
} from '../internal/listHelpers';
import {
  getMarkdownListAudit,
  peekMarkdownListAudit,
  setMarkdownStructureKeys,
} from '../internal/markdownEncodeScope';
import { encodeMarkdownParagraph } from '../internal/markdownIntrinsics';
import type { MarkdownEncoded } from '../internal/markdownMappingsValidate';
import { getMarkdownParagraphType } from '../internal/markdownParagraph';
import { walkMdast } from '../internal/walkMdast';
import type {
  List as MdList,
  ListItem as MdListItem,
  Root,
  RootContent as MdRootContent,
} from '../mdast';
import { isMdFlowContent, isMdPhrasingContent } from './mdastContent';
import { reportOmittedProperties } from './reportOmittedProperties';

// List topology Markdown writes through list structure, never tag attributes.
const LIST_KEYS: ReadonlySet<string> = new Set([
  'checked',
  'indent',
  'listId',
  'listLevels',
  'listRestart',
  'listStart',
  'listStyle',
  'listType',
]);
const CONTINUATION_KEYS: ReadonlySet<string> = new Set(['indent']);
const NO_KEYS: ReadonlySet<string> = new Set();

// CommonMark reads at most nine digits in an ordered list marker.
const MAX_LIST_MARKER = 999_999_999;

type ListNodeEncoder = (
  node: ElementNode,
  options: SerializeMdContext
) => MarkdownEncoded | undefined;

const reportListLoss = (
  options: SerializeMdContext,
  node: SerializableListElement,
  key: string,
  message: string
) =>
  options.report({
    code: 'markdown-property-omitted',
    impact: 'lossy',
    key,
    message,
    model: options.modelLocation(node),
    owner: 'list',
    phase: 'serialize',
    reason: 'unsupported',
    severity: 'warning',
  });

export const finishMarkdownLists = (
  tree: Root,
  options: SerializeMdContext
) => {
  const audit = peekMarkdownListAudit(options);

  if (!audit) return;

  walkMdast<MdList>(tree, 'list', (list) => {
    const node = audit.firstItems.get(list);

    if (
      !node ||
      list.start == null ||
      (list.start >= 0 &&
        list.start + list.children.length - 1 <= MAX_LIST_MARKER)
    ) {
      return;
    }
    reportListLoss(
      options,
      node,
      'listStart',
      `Markdown cannot number a list from ${list.start}; it was written from 1.`
    );
    list.start = undefined;
  });

  const countedList = (list: MdList) => {
    const chain: MdList[] = [];
    let counted = list;

    for (
      let previous = audit.countsAs.get(counted);
      previous;
      previous = audit.countsAs.get(counted)
    ) {
      chain.push(counted);
      counted = previous;
    }
    for (const member of chain) audit.countsAs.set(member, counted);

    return counted;
  };
  const listsById = new Map<
    string,
    { lists: Set<MdList>; node: SerializableListElement }
  >();
  const idsByList = new Map<MdList, Map<string, SerializableListElement>>();

  for (const { id, list, node } of audit.items) {
    const read = countedList(list);
    const source = listsById.get(id) ?? { lists: new Set(), node };
    const ids = idsByList.get(read) ?? new Map();

    source.lists.add(read);
    listsById.set(id, source);
    if (!ids.has(id)) ids.set(id, node);
    idsByList.set(read, ids);
  }
  for (const [id, { lists, node }] of listsById) {
    if (lists.size > 1) {
      reportListLoss(
        options,
        node,
        'listId',
        `Markdown cannot keep list "${id}" as one list; it reads back as ${lists.size} lists.`
      );
    }
  }
  for (const ids of idsByList.values()) {
    if (ids.size > 1) {
      reportListLoss(
        options,
        [...ids.values()][1],
        'listId',
        `Markdown cannot keep ${ids.size} lists apart; they read back as one list.`
      );
    }
  }
};

// An ordered Markdown list starts at the number its first item shows, so a
// list split by other blocks or interleaved with another keeps its numbers.
const getListStart = (
  node: SerializableListElement,
  options: SerializeMdContext
) => {
  if (node.listType !== 'numbered') return undefined;

  const unwrap = options.clipboardUnwrapTypes;
  const document =
    unwrap?.size && !node.listId
      ? {
          ...options.document,
          children: options.document.children.flatMap((child) =>
            typeof child.type === 'string' &&
            unwrap.has(child.type) &&
            Array.isArray(child.children)
              ? child.children
              : [child]
          ),
        }
      : options.document;
  const start =
    getDocumentListOrdinal(
      document,
      options.modelLocation(node)?.root ?? 'main',
      node
    ) ??
    node.listRestart ??
    node.listStart;

  return start === 1 ? undefined : start;
};

const toListItemContent = (node: MdRootContent): MdListItem['children'] =>
  isMdFlowContent(node)
    ? [node]
    : isMdPhrasingContent(node)
      ? [{ children: [node], type: 'paragraph' }]
      : [];

const encodeListNode = (
  node: ElementNode,
  options: SerializeMdContext,
  encodeNode: ListNodeEncoder,
  paragraphType: string,
  structureKeys: ReadonlySet<string>,
  represented: (isParagraph: boolean) => ReadonlySet<string>
): MdListItem['children'] => {
  if (node.type === paragraphType) {
    reportOmittedProperties(node, represented(true), options, 'list');

    return [encodeMarkdownParagraph(node, options)];
  }
  setMarkdownStructureKeys(options, node, structureKeys);
  const encoded = encodeNode(node, options);

  if (!encoded) return [];
  const content = encoded.nodes.flatMap(toListItemContent);

  reportOmittedProperties(
    node,
    new Set([
      ...encoded.claimed,
      ...represented(content[0]?.type === 'paragraph'),
    ]),
    options,
    encoded.owner
  );

  return content;
};

/**
 * The list properties Markdown carries for an item at `depth` that is (or is
 * not) the first item of its Markdown list. A task checkbox needs paragraph
 * content. Anything else is reported.
 */
const representedListProperties = (
  node: SerializableListElement,
  list: MdList,
  depth: number,
  paragraph: boolean
) => {
  const represented = new Set<string>();
  const first = list.children.length === 0;
  const task = node.listType === 'task';

  if (!task || (paragraph && typeof node.checked === 'boolean')) {
    represented.add('listType');
  }
  // Markdown groups an item with its list; the id itself is not written.
  represented.add('listId');
  if (task && paragraph) represented.add('checked');
  if ((node.indent ?? 1) === depth + 1) represented.add('indent');
  if (getSerializableListStyle(node) === undefined) {
    represented.add('listStyle');
  }
  if (first && list.ordered && node.listStart === (list.start ?? 1)) {
    represented.add('listStart');
  }

  return represented;
};

export const listToMdastTree = (
  nodes: readonly ElementNode[],
  options: SerializeMdContext,
  encodeNode: ListNodeEncoder
): MdList => {
  const [firstNode] = nodes;

  if (!firstNode || !isListElement(firstNode, options)) {
    throw new Error('Cannot create a list from empty nodes');
  }

  const paragraphType = getMarkdownParagraphType(options.registry);
  const audit = getMarkdownListAudit(options);

  const createMdList = (first: SerializableListElement): MdList => {
    const list: MdList = {
      children: [],
      ordered: first.listType === 'numbered',
      spread: options.spread ?? false,
      start: getListStart(first, options),
      type: 'list',
    };
    audit.firstItems.set(list, first);
    return list;
  };
  const root = createMdList(firstNode);

  type StackFrame = {
    depth: number;
    indent: number;
    item: SerializableListElement;
    list: MdList;
    parent: MdListItem | null;
  };
  const indentStack: StackFrame[] = [
    {
      depth: 0,
      indent: firstNode.indent ?? 1,
      item: firstNode,
      list: root,
      parent: null,
    },
  ];
  const unwindTo = (targetIndent: number): StackFrame => {
    while (indentStack.length > 1) {
      const top = indentStack.at(-1);
      if (!top) throw new Error('Expected value to be defined');
      if (top.indent <= targetIndent) break;
      indentStack.pop();
    }
    const frame = indentStack.at(-1);
    if (!frame) throw new Error('Stack should never be empty');
    return frame;
  };

  const openNestedList = (
    parent: MdListItem,
    frame: { depth: number; list: MdList },
    parentIndent: number,
    next: ElementNode | undefined
  ) => {
    if (
      !next ||
      !isListElement(next, options) ||
      (next.indent ?? 1) <= parentIndent
    ) {
      return;
    }
    const nestedList = createMdList(next);

    parent.children.push(nestedList);
    audit.countsAs.set(nestedList, frame.list);
    indentStack.push({
      depth: frame.depth + 1,
      indent: next.indent ?? 1,
      item: next,
      list: nestedList,
      parent,
    });
  };

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const nextNode = nodes[i + 1];

    if (!isListElement(node, options)) {
      const ownerIndent = Number(node.indent) - 1;
      const frame = unwindTo(ownerIndent);
      const owner = frame.list.children.at(-1);
      if (!owner) throw new Error('Expected an open list item');

      // Markdown parsing gives a block inside an item at list depth d (0 for
      // the outer list) indent d + 2, so only that indent is written.
      const indentWritten = Number(node.indent) === frame.depth + 2;
      owner.children.push(
        ...encodeListNode(
          node,
          options,
          encodeNode,
          paragraphType,
          CONTINUATION_KEYS,
          () => (indentWritten ? CONTINUATION_KEYS : NO_KEYS)
        )
      );
      owner.spread = true;
      openNestedList(owner, frame, ownerIndent, nextNode);
      continue;
    }

    const currentIndent = node.indent ?? 1;
    let stackTop = unwindTo(currentIndent);

    const hasExplicitRestart =
      node.listType === 'numbered' &&
      typeof node.listRestart === 'number' &&
      stackTop.list.children.length > 0;
    const isOtherList = !isSameMarkdownList(stackTop.item, node);
    const hasSameIndentBoundary =
      stackTop.indent === currentIndent &&
      (isOtherList || hasExplicitRestart) &&
      !!stackTop.parent;

    if (hasSameIndentBoundary) {
      const siblingList = createMdList(node);

      if (!stackTop.parent) throw new Error('Expected value to be defined');
      stackTop.parent.children.push(siblingList);
      if (!isOtherList) audit.countsAs.set(siblingList, stackTop.list);

      stackTop = {
        depth: stackTop.depth,
        indent: currentIndent,
        item: node,
        list: siblingList,
        parent: stackTop.parent,
      };
      indentStack[indentStack.length - 1] = stackTop;
    }

    const targetList = stackTop.list;
    const targetDepth = stackTop.depth;
    const content = encodeListNode(
      node,
      options,
      encodeNode,
      paragraphType,
      LIST_KEYS,
      (isParagraph) =>
        representedListProperties(node, targetList, targetDepth, isParagraph)
    );

    const listItem: MdListItem = {
      checked: null,
      children: content,
      spread: options.spread ?? false,
      type: 'listItem',
    };

    if (
      node.listType === 'task' &&
      node.checked !== undefined &&
      content[0]?.type === 'paragraph'
    ) {
      listItem.checked = node.checked;
    }

    targetList.children.push(listItem);
    if (typeof node.listId === 'string') {
      audit.items.push({ id: node.listId, list: targetList, node });
    }

    openNestedList(listItem, stackTop, currentIndent, nextNode);
    // An empty item's paragraph would be written as a placeholder, which a
    // nested list starting at a number other than 1 cannot interrupt, so the
    // nested list starts on the item's own line instead.
    if (
      listItem.checked === null &&
      listItem.children[1]?.type === 'list' &&
      node.type === paragraphType &&
      node.children.every((child) => isTextNode(child) && !child.text)
    ) {
      listItem.children.shift();
    }
  }

  return root;
};
