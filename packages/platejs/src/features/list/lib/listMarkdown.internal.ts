import {
  BaseParagraphPlugin,
  type Descendant,
  type EditorDocumentValue,
  type Element,
  type RootKey,
} from '../../../core';
import { groupMarkdownInlineRuns } from '../../../internal/plugin/markdownParagraph';
import { isTextBlockElement } from '../../../internal/plugin/pluginFormatOperation';
import type {
  MarkdownMappingDiagnosticInput,
  MarkdownOmittedPropertyInput,
} from '../../../lib/plugin/PluginFormatContext';
import { createListId } from './listIdentity.internal';
import {
  getDocumentListMarker,
  getDocumentListOrdinal,
  type ListStyleScheme,
} from './listIndex.internal';

export const ownsMarkdownListType = (
  schemaView: {
    property: (input: {
      key: string;
      placement: 'element';
      type: string;
    }) => { id: string } | null;
  },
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

export const encodeListPlainText = ({
  children,
  document,
  node,
  pluginState,
  root,
}: {
  children: string;
  document: EditorDocumentValue;
  node: Element;
  pluginState?: Readonly<{ defaultLevelStyles?: ListStyleScheme }>;
  root: RootKey;
}) => {
  if (!node.listType) return undefined;

  const indent =
    'indent' in node && typeof node.indent === 'number' ? node.indent : 1;
  const depth = Math.max(0, indent - 1);
  const scheme = pluginState?.defaultLevelStyles;
  const resolved = getDocumentListMarker(document, root, node, scheme);
  const marker =
    node.listType === 'task'
      ? `- [${node.checked ? 'x' : ' '}]`
      : node.listType === 'numbered'
        ? (resolved?.label ??
          `${getDocumentListOrdinal(document, root, node)}.`)
        : (resolved?.label ?? '-');

  return `${'  '.repeat(depth)}${marker} ${children}`;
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
    isInline: (child: Element) => boolean;
    node: MdastListNode<TChild>;
    registry: {
      type: (plugin: typeof BaseParagraphPlugin) => string | undefined;
    };
    report: (
      diagnostic: MarkdownMappingDiagnosticInput | MarkdownOmittedPropertyInput
    ) => void;
    schema: {
      element: (type: string) => {
        behavior?: { inline?: boolean; object?: boolean; void?: boolean };
      } | null;
      property: (input: {
        key: string;
        placement: 'element';
        type: string;
      }) => { id: string } | null;
    };
  },
  listPropertyIds?: Readonly<
    Partial<Record<'checked' | 'listId' | 'listStart' | 'listType', string>>
  >
): Element[] => {
  const type = registry.type(BaseParagraphPlugin);

  if (!type) {
    throw new Error('List Markdown decoding requires paragraphs.');
  }
  // One report per lost property and block type in a list: every
  // report carries the whole list's source.
  const reported = new Set<string>();
  const reportOnce = (
    loss: string,
    diagnostic: MarkdownMappingDiagnosticInput | MarkdownOmittedPropertyInput
  ) => {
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
    block: Element,
    properties: Readonly<Record<string, unknown>>
  ): Element => ({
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
  // A text block the list cannot hold becomes the item's paragraph, as
  // HTML reads it, so the item keeps its place and number. Any other
  // block leaves the list and stays among its parent item's blocks.
  const toItem = (
    block: Element,
    indent: number,
    listProperties: Readonly<Record<string, unknown>>
  ): Element => {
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
  ): Element[] => {
    const items: Element[] = [];
    const ordered = Boolean(list.ordered);
    const start = list.start ?? 1;
    let pendingStart = ordered && start !== 1 ? start : undefined;

    list.children.forEach((listItem) => {
      const { checked } = listItem;
      const task = typeof checked === 'boolean';
      const listType = task ? 'task' : ordered ? 'numbered' : 'bulleted';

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
