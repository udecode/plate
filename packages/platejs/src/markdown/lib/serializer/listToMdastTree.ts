import { isTextNode } from '../../../core';
import { type ElementNode, failInvariant } from '../internal/coreCompat';
import { getDocumentListOrdinal } from '../internal/listHelpers';
import { encodeMarkdownParagraph } from '../internal/markdownIntrinsics';
import { setMarkdownStructureKeys } from '../internal/markdownMappingsValidate';
import { getMarkdownParagraphType } from '../internal/markdownParagraph';
import { walkMdast } from '../internal/walkMdast';
import type {
  List as MdList,
  ListItem as MdListItem,
  Root,
  RootContent as MdRootContent,
} from '../mdast';
import type { SerializeMdContext } from '../types';
import { encodeMdastNode, isListElement } from './convertNodesSerialize';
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

type SerializableListElement = ElementNode & {
  checked?: boolean;
  indent?: number;
  listId?: string;
  listRestart?: number;
  listStart?: number;
  listStyle?: string;
  listType: string;
};

// CommonMark reads at most nine digits in an ordered list marker.
const MAX_LIST_MARKER = 999_999_999;

type ListAudit = {
  countsAs: Map<MdList, MdList>;
  firstItems: Map<MdList, SerializableListElement>;
  items: Array<
    Readonly<{ id: string; list: MdList; node: SerializableListElement }>
  >;
};

const listAudits = new WeakMap<object, ListAudit>();

const auditScopeOf = (options: SerializeMdContext) =>
  options.encodeScope ?? options.operation;

const getListAudit = (options: SerializeMdContext) => {
  const scope = auditScopeOf(options);
  let audit = listAudits.get(scope);

  if (!audit) {
    audit = { countsAs: new Map(), firstItems: new Map(), items: [] };
    listAudits.set(scope, audit);
  }

  return audit;
};

export const commitMarkdownListAudit = (fromScope: object, toScope: object) => {
  const source = listAudits.get(fromScope);

  if (!source) return;
  let target = listAudits.get(toScope);

  if (!target) {
    target = { countsAs: new Map(), firstItems: new Map(), items: [] };
    listAudits.set(toScope, target);
  }
  for (const [list, previous] of source.countsAs) {
    target.countsAs.set(list, previous);
  }
  for (const [list, first] of source.firstItems) {
    target.firstItems.set(list, first);
  }
  target.items.push(...source.items);
};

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

export const continueMarkdownList = (
  options: SerializeMdContext,
  list: MdList,
  previous: MdList
) => {
  getListAudit(options).countsAs.set(list, previous);
};

export const finishMarkdownLists = (
  tree: Root,
  options: SerializeMdContext
) => {
  const audit = listAudits.get(auditScopeOf(options));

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

const isListItemNode = (
  node: ElementNode,
  options: SerializeMdContext
): node is SerializableListElement => isListElement(node, options);

const encodeContinuation = (
  node: ElementNode,
  options: SerializeMdContext,
  indentWritten: boolean
) => {
  const paragraphType = getMarkdownParagraphType(options.registry);
  const written = indentWritten ? ['indent'] : [];

  if (node.type === paragraphType) {
    reportOmittedProperties(node, new Set(written), options, 'list');

    return [encodeMarkdownParagraph(node, options)];
  }
  setMarkdownStructureKeys(options, node, CONTINUATION_KEYS);
  const encoded = encodeMdastNode(node, options);

  if (!encoded) return [];
  reportOmittedProperties(
    node,
    new Set([...encoded.claimed, ...written]),
    options,
    encoded.owner
  );

  return encoded.nodes.flatMap(toListItemContent);
};

const toListItemContent = (node: MdRootContent): MdListItem['children'] =>
  isMdFlowContent(node)
    ? [node]
    : isMdPhrasingContent(node)
      ? [{ children: [node], type: 'paragraph' }]
      : [];

const getSerializableListStyle = (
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
  options: SerializeMdContext
): MdList => {
  const [firstNode] = nodes;

  if (!firstNode || !isListItemNode(firstNode, options)) {
    throw new Error('Cannot create a list from empty nodes');
  }

  const paragraphType = getMarkdownParagraphType(options.registry);
  const audit = getListAudit(options);

  const root: MdList = {
    children: [],
    ordered: firstNode.listType === 'numbered',
    spread: options.spread ?? false,
    start: getListStart(firstNode, options),
    type: 'list',
  };

  const indentStack: Array<{
    depth: number;
    indent: number;
    list: MdList;
    parent: MdListItem | null;
    item: SerializableListElement;
  }> = [
    {
      depth: 0,
      indent: firstNode.indent ?? 1,
      item: firstNode,
      list: root,
      parent: null,
    },
  ];

  audit.firstItems.set(root, firstNode);

  const openNestedList = (
    parent: MdListItem,
    frame: { depth: number; list: MdList },
    parentIndent: number,
    next: ElementNode | undefined
  ) => {
    if (
      !next ||
      !isListItemNode(next, options) ||
      (next.indent ?? 1) <= parentIndent
    ) {
      return;
    }
    const nestedList: MdList = {
      children: [],
      ordered: next.listType === 'numbered',
      spread: options.spread ?? false,
      start: getListStart(next, options),
      type: 'list',
    };

    parent.children.push(nestedList);
    audit.firstItems.set(nestedList, next);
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

    if (!isListItemNode(node, options)) {
      const ownerIndent = Number(node.indent) - 1;

      while (
        indentStack.length > 1 &&
        (indentStack.at(-1) ?? failInvariant('Expected value to be defined'))
          .indent > ownerIndent
      ) {
        indentStack.pop();
      }
      const frame =
        indentStack.at(-1) ?? failInvariant('Expected value to be defined');
      const owner =
        frame.list.children.at(-1) ??
        failInvariant('Expected an open list item');

      // Markdown parsing gives a block inside an item at list depth d (0 for
      // the outer list) indent d + 2, so only that indent is written.
      owner.children.push(
        ...encodeContinuation(
          node,
          options,
          Number(node.indent) === frame.depth + 2
        )
      );
      owner.spread = true;
      openNestedList(owner, frame, ownerIndent, nextNode);
      continue;
    }

    const currentIndent = node.indent ?? 1;

    while (
      indentStack.length > 1 &&
      (indentStack.at(-1) ?? failInvariant('Expected value to be defined'))
        .indent > currentIndent
    ) {
      indentStack.pop();
    }

    let stackTop = indentStack.at(-1);
    if (!stackTop) {
      throw new Error('Stack should never be empty');
    }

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
      const siblingList: MdList = {
        children: [],
        ordered: node.listType === 'numbered',
        spread: options.spread ?? false,
        start: getListStart(node, options),
        type: 'list',
      };

      (
        stackTop.parent ?? failInvariant('Expected value to be defined')
      ).children.push(siblingList);
      audit.firstItems.set(siblingList, node);
      if (!isOtherList) audit.countsAs.set(siblingList, stackTop.list);

      indentStack[indentStack.length - 1] = {
        depth: stackTop.depth,
        indent: currentIndent,
        item: node,
        list: siblingList,
        parent: stackTop.parent,
      };

      stackTop =
        indentStack.at(-1) ?? failInvariant('Expected value to be defined');
    }

    let content: MdListItem['children'];

    if (node.type === paragraphType) {
      reportOmittedProperties(
        node,
        representedListProperties(node, stackTop.list, stackTop.depth, true),
        options,
        'list'
      );
      content = [encodeMarkdownParagraph(node, options)];
    } else {
      setMarkdownStructureKeys(options, node, LIST_KEYS);
      const encoded = encodeMdastNode(node, options);

      content = encoded ? encoded.nodes.flatMap(toListItemContent) : [];
      if (encoded) {
        reportOmittedProperties(
          node,
          new Set([
            ...encoded.claimed,
            ...representedListProperties(
              node,
              stackTop.list,
              stackTop.depth,
              content[0]?.type === 'paragraph'
            ),
          ]),
          options,
          encoded.owner
        );
      }
    }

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

    stackTop.list.children.push(listItem);
    if (typeof node.listId === 'string') {
      audit.items.push({ id: node.listId, list: stackTop.list, node });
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
