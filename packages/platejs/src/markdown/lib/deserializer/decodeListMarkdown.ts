import {
  type Descendant,
  type ElementNode,
  isElementNode,
  type PluginFormatRegistry,
} from '../../../core';
import type { ListType } from '../internal/listHelpers';
import { type MarkdownSchemaView, PLUGINS } from '../internal/markdownHost';
import type {
  MarkdownMappingDiagnosticInput,
  MarkdownOmittedPropertyInput,
} from '../internal/markdownNodeMapping';
import { groupMarkdownInlineRuns } from '../internal/markdownParagraph';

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
