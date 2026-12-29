import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type PluginFormatRegistry,
} from '../../core';
import {
  getMarkdownListAudit,
  isMdFlowContent,
  isMdPhrasingContent,
  peekMarkdownListAudit,
  reportOmittedProperties,
  setMarkdownStructureKeys,
} from '../encode';
import { PLUGINS } from '../host';
import type {
  MarkdownEncoded,
  MarkdownMappingDiagnosticInput,
  MarkdownOmittedPropertyInput,
  SerializeMdContext,
} from '../mapping-types';
import {
  type List as MdList,
  type ListItem as MdListItem,
  type Root,
  type RootContent as MdRootContent,
  walkMdast,
} from '../mdast';
import {
  encodeMarkdownParagraph,
  getMarkdownParagraphType,
  groupMarkdownInlineRuns,
} from '../paragraphs';
import type { MarkdownSchemaView } from '../schema';

let fallbackListIdSeq = 0;

const createListId = (
  node?: Readonly<{
    position?: Readonly<{
      start?: Readonly<{ column?: number; line?: number; offset?: number }>;
    }>;
  }>
): string => {
  const start = node?.position?.start;
  if (typeof start?.offset === 'number') {
    return `list-pos-${start.offset}`;
  }
  if (typeof start?.line === 'number' && typeof start?.column === 'number') {
    return `list-pos-${start.line}-${start.column}`;
  }
  fallbackListIdSeq += 1;
  return `list-seq-${fallbackListIdSeq}`;
};

const isTextBlockElement = (
  block: ElementNode,
  schemaView: Pick<MarkdownSchemaView, 'element'>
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
  position?: Readonly<{
    start?: Readonly<{ column?: number; line?: number; offset?: number }>;
  }>;
  start?: number | null;
  type: 'list';
};

type ListDiagnostic =
  | MarkdownMappingDiagnosticInput
  | MarkdownOmittedPropertyInput;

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
    report: (diagnostic: ListDiagnostic) => void;
    schema: MarkdownSchemaView;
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
  const reportOnce = (loss: string, diagnostic: ListDiagnostic) => {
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
          const sublist = child as unknown as MdastListNode<TChild>;
          items.push(
            ...parseList(
              sublist,
              indent + 1,
              sublists === 1 ? listId : createListId(sublist)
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

  return parseList(node, 1, createListId(node));
};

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

/** The blocks of a document once the clipboard has unwrapped their containers. */
const unwrappedBlocks = new WeakMap<object, readonly Descendant[]>();

const getUnwrappedBlocks = ({
  clipboardUnwrapTypes,
  document,
  operation,
}: SerializeMdContext): readonly Descendant[] => {
  const known = unwrappedBlocks.get(operation);

  if (known) return known;
  const blocks = document.children.flatMap((child) =>
    isElementNode(child) && clipboardUnwrapTypes?.has(child.type)
      ? child.children
      : [child]
  );

  unwrappedBlocks.set(operation, blocks);

  return blocks;
};

const getSiblings = (
  node: SerializableListElement,
  options: SerializeMdContext
): readonly Descendant[] => {
  const { children, roots } = options.document;
  const { path = [], root } = options.modelLocation(node) ?? {};
  let siblings =
    roots && root !== undefined && Object.hasOwn(roots, root)
      ? (roots[root] ?? children)
      : children;

  for (const at of path.slice(0, -1)) {
    const parent = siblings[at];

    siblings = isElementNode(parent) ? parent.children : [];
  }

  return siblings;
};

// An ordered Markdown list starts at the number its first item shows, so a
// list split by other blocks or interleaved with another keeps its numbers.
const getListStart = (
  node: SerializableListElement,
  options: SerializeMdContext
) => {
  if (node.listType !== 'numbered') return undefined;
  const unwrapped =
    options.clipboardUnwrapTypes?.size && !node.listId
      ? getListOrdinals(getUnwrappedBlocks(options)).get(node)
      : undefined;
  const start =
    unwrapped ??
    getListOrdinals(getSiblings(node, options)).get(node) ??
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

const ordinalsBySiblings = new WeakMap<
  readonly Descendant[],
  ReadonlyMap<Descendant, number>
>();

/**
 * The number of each numbered item among its siblings. Items with one `listId`
 * count on across other blocks. Items without an id count on only while they are
 * neighbors, and an item ends all lists that are deeper than itself.
 */
const getListOrdinals = (
  siblings: readonly Descendant[]
): ReadonlyMap<Descendant, number> => {
  const known = ordinalsBySiblings.get(siblings);

  if (known) return known;
  const ordinals = new Map<Descendant, number>();
  /** The last number at each depth of each list. */
  const lists = new Map<string, Map<number, number>>();
  const endDeeper = (id: string, depth: number) => {
    const list = lists.get(id);

    for (const own of list?.keys() ?? []) if (own > depth) list?.delete(own);
  };

  for (const node of siblings) {
    if (!isListItem(node)) {
      const { indent } = node as Readonly<{ indent?: unknown }>;

      endDeeper('', (typeof indent === 'number' ? indent : 0) - 1);
      continue;
    }
    const { listId: id = '', listRestart, listStart } = node;
    const depth = listItemDepth(node);

    if (id) lists.delete('');
    endDeeper(id, depth);
    const list = lists.get(id) ?? new Map<number, number>();
    const last = list.get(depth);

    lists.set(id, list);
    if (node.listType !== 'numbered') {
      list.delete(depth);
      continue;
    }
    const next = last === undefined ? listStart : last + 1;
    const ordinal = [listRestart, next].find(isListOrdinal) ?? 1;

    list.set(depth, ordinal);
    if (!ordinals.has(node)) ordinals.set(node, ordinal);
  }
  ordinalsBySiblings.set(siblings, ordinals);

  return ordinals;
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
