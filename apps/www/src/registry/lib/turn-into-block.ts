import {
  type Block,
  BlockquotePlugin,
  blockquoteToggle,
  blocksIn,
  chainAt,
  defineCommand,
  editorOf,
  elementOf,
  type ElementNode,
  findAbove,
  getPluginStore,
  hasPlugin,
  headingLevel,
  HeadingPlugin,
  headingSetLevel,
  isElementNode,
  listClear,
  ListPlugin,
  listSet,
  type ListType,
  type NodeKey,
  ParagraphPlugin,
  pluginElementType,
  pluginOptions,
  pluginShortcuts,
  point,
  replace,
  select,
  selectionOf,
  setProps,
  type Transaction,
} from 'platejs';
import type { Editor } from 'platejs/react';

export type LeafFormat = `heading-${1 | 2 | 3 | 4 | 5 | 6}` | ListType | 'text';

export const HEADING_LEAF_FORMATS = [
  ['heading-1', 'Heading 1'],
  ['heading-2', 'Heading 2'],
  ['heading-3', 'Heading 3'],
  ['heading-4', 'Heading 4'],
  ['heading-5', 'Heading 5'],
  ['heading-6', 'Heading 6'],
] as const;

export const LIST_LEAF_FORMATS = [
  ['bulleted', 'Bulleted list'],
  ['numbered', 'Numbered list'],
  ['task', 'To-do list'],
] as const;

const LEAF_FORMAT_LABELS = new Map<LeafFormat, string>([
  ['text', 'Text'],
  ...HEADING_LEAF_FORMATS,
  ...LIST_LEAF_FORMATS,
]);

const EMPTY_HEADING_LEVELS: readonly number[] = [];

export const getLeafFormatLabel = (format: LeafFormat | undefined) =>
  format ? (LEAF_FORMAT_LABELS.get(format) ?? 'Mixed') : 'Mixed';

export const getConfiguredHeadingLevels = (
  editor: Editor
): readonly number[] => {
  if (!hasPlugin(editor, HeadingPlugin)) return EMPTY_HEADING_LEVELS;
  const levels = getPluginStore(editor, HeadingPlugin).get('levels');
  return Array.isArray(levels)
    ? (levels as readonly number[])
    : EMPTY_HEADING_LEVELS;
};

export const getHeadingLeafFormats = (
  levels: readonly number[],
  options?: { activeFormat?: LeafFormat; maxCount?: number }
) => {
  if (levels.length === 0) return [];

  const allowed = new Set<number>(levels);
  const filtered = HEADING_LEAF_FORMATS.filter(
    ([value], index) =>
      allowed.has(index + 1) || value === options?.activeFormat
  );

  return options?.maxCount === undefined
    ? filtered
    : filtered.slice(0, options.maxCount);
};

export const isWrappedInBlockquote = (
  editor: Editor,
  entries: readonly Block[]
) => {
  if (!hasPlugin(editor, BlockquotePlugin) || entries.length === 0) {
    return false;
  }
  const bqType = pluginElementType(editor, BlockquotePlugin);
  return entries.every(
    (block) =>
      block.node.type === bqType ||
      chainAt(editor, point(block.at, block.root)).some(
        (ancestor) => ancestor.node.type === bqType
      )
  );
};

export const readBlocks = (editor: Editor): readonly Block[] => {
  if (!selectionOf(editor)) return [];
  return blocksIn(editor);
};

export const getLeafFormat = (
  editor: Editor,
  node: ElementNode
): LeafFormat => {
  if (hasPlugin(editor, ListPlugin) && node.listType) {
    if (node.listType === 'numbered') return 'numbered';
    if (node.listType === 'task') return 'task';

    return 'bulleted';
  }
  const level = hasPlugin(editor, HeadingPlugin)
    ? headingLevel(editor, node)
    : undefined;

  return level !== undefined && level >= 1 && level <= 6
    ? `heading-${level as 1 | 2 | 3 | 4 | 5 | 6}`
    : 'text';
};

export const isLeafFormatActive = (editor: Editor, value: LeafFormat) => {
  const entries = readBlocks(editor);

  return (
    entries.length > 0 &&
    entries.every((block) => getLeafFormat(editor, block.node) === value)
  );
};

const LIST_TYPES = new Set<LeafFormat>(['bulleted', 'numbered', 'task']);

const isListFormat = (format: LeafFormat): format is ListType =>
  LIST_TYPES.has(format);

const headingLevelOf = (format: LeafFormat) =>
  format.startsWith('heading-')
    ? (Number(format.slice('heading-'.length)) as 1 | 2 | 3 | 4 | 5 | 6)
    : undefined;

const parentAllowsParagraph = (tx: Transaction, block: Block): boolean => {
  const chain = chainAt(tx, point(block.start, block.root));
  const parent = chain.at(-2);
  if (!parent) return true;
  const spec = tx.state.schema.nodes[parent.node.type];
  if (!spec?.content) return true;
  if (spec.content === 'block+' || spec.content === 'block*') return true;
  return spec.content.split(/[|+*\s()]+/).includes('paragraph');
};

const listAllowedTypes = (tx: Transaction): ReadonlySet<string> | null => {
  const editor = editorOf(tx);
  const opts = pluginOptions<{
    readonly targetPlugins?: ReadonlyArray<string | { readonly key: string }>;
  }>(editor, ListPlugin);
  if (!opts?.targetPlugins?.length) return null;
  return new Set(
    opts.targetPlugins.map((target) =>
      typeof target === 'string'
        ? target
        : pluginElementType(editor, target.key)
    )
  );
};

/** Applies a leaf block format inside an active transaction. */
export const applyLeafFormat = (
  tx: Transaction,
  format: LeafFormat,
  listInstalled: boolean
): boolean => {
  if (isListFormat(format)) {
    const blocks = blocksIn(tx);
    if (blocks.length === 0) return false;
    const summaryType = tx.state.schema.nodes.summary ? 'summary' : null;
    const allowedList = listAllowedTypes(tx);
    const detailsToUnwrap = new Map<NodeKey, Block>();
    for (const block of blocks) {
      if (block.node.type === summaryType) {
        const details = findAbove(
          tx,
          'details',
          point(block.start, block.root)
        );
        if (!details) return false;
        const bodyChildren = details.node.children.slice(1);
        const bodyUnsupported = bodyChildren.some(
          (child) =>
            !isElementNode(child) ||
            (allowedList !== null && !allowedList.has(child.type)) ||
            !tx.state.schema.nodes[child.type]?.content?.includes('text')
        );
        if (bodyUnsupported) return false;
        detailsToUnwrap.set(details.key, details);
      } else if (
        allowedList !== null &&
        !allowedList.has(block.node.type) &&
        !parentAllowsParagraph(tx, block)
      ) {
        return false;
      }
    }

    if (detailsToUnwrap.size > 0) {
      const unwrapped = [...detailsToUnwrap.values()].sort(
        (a, b) => b.at - a.at
      );
      for (const details of unwrapped) {
        const live = elementOf(tx, details.key);
        if (!live) continue;
        const [first, ...rest] = live.node.children;
        const baseIndent =
          typeof live.node.indent === 'number' && live.node.indent > 0
            ? live.node.indent
            : 1;
        const converted: ElementNode[] = [];
        if (first && isElementNode(first)) {
          converted.push({
            children: first.children,
            indent: baseIndent,
            listType: format,
            type: 'paragraph',
          });
        }
        for (const child of rest) {
          if (!isElementNode(child)) continue;
          const childIndent =
            typeof child.indent === 'number' && child.indent > 0
              ? child.indent + baseIndent
              : baseIndent + 1;
          converted.push({
            ...child,
            indent: childIndent,
            listType: format,
            type: 'paragraph',
          });
        }
        replace(tx, live.at, live.end + 1, live.root, converted, 'precise');
        select(tx, point(live.at + 1, live.root));
      }
      const remaining = blocksIn(tx).filter(
        (block) =>
          block.node.type !== summaryType && block.node.listType !== format
      );
      for (const block of [...remaining].reverse()) {
        if (
          block.node.type !== 'paragraph' &&
          parentAllowsParagraph(tx, block)
        ) {
          setProps(tx, block.key, { level: null, type: 'paragraph' });
        }
      }
      if (remaining.length > 0) {
        listSet(tx, { type: format });
      }
      return true;
    }

    for (const block of [...blocks].reverse()) {
      if (
        block.node.type !== 'paragraph' &&
        block.node.type !== summaryType &&
        parentAllowsParagraph(tx, block)
      ) {
        setProps(tx, block.key, { level: null, type: 'paragraph' });
      }
    }
    return listSet(tx, { type: format });
  }

  const level = headingLevelOf(format);
  let applied = false;
  if (level === undefined) {
    const blocks = blocksIn(tx);
    if (blocks.length === 0) return false;
    const summaryType = tx.state.schema.nodes.summary ? 'summary' : null;
    for (const block of [...blocks].reverse()) {
      if (block.node.type === summaryType) {
        if (block.node.level !== undefined) {
          setProps(tx, block.key, { level: null });
        }
      } else if (block.node.type !== 'paragraph') {
        setProps(tx, block.key, { level: null, type: 'paragraph' });
      } else if (block.node.level !== undefined) {
        setProps(tx, block.key, { level: null });
      }
      applied = true;
    }
  } else {
    applied = headingSetLevel(tx, level);
  }

  if (applied && listInstalled) {
    listClear(tx, level !== undefined ? { preserveProps: true } : undefined);
  }

  return applied;
};

/**
 * Turn the selected leaf blocks into a format. `editor.can(...)` asks whether
 * the editor admits it: a lock, the schema, read-only or Suggesting can refuse it.
 */
export const turnIntoLeaf = defineCommand<
  Readonly<{ format: LeafFormat; listInstalled: boolean }>
>('turn-into:leaf', (tx, { format, listInstalled }) =>
  applyLeafFormat(tx, format, listInstalled)
);

export const isLeafFormatAvailable = (editor: Editor, format: LeafFormat) => {
  if (isListFormat(format)) return hasPlugin(editor, ListPlugin);

  const level = headingLevelOf(format);

  if (level === undefined) return true;
  return getConfiguredHeadingLevels(editor).includes(level);
};

const leafInput = (editor: Editor, format: LeafFormat) => ({
  format,
  listInstalled: hasPlugin(editor, ListPlugin),
});

export const setLeafFormat = (
  editor: Editor,
  format: LeafFormat,
  { skipIfActive = false }: { skipIfActive?: boolean } = {}
) => {
  if (
    editor.readOnly ||
    !isLeafFormatAvailable(editor, format) ||
    (skipIfActive &&
      !isListFormat(format) &&
      isLeafFormatActive(editor, format) &&
      (format !== 'text' ||
        readBlocks(editor).every((block) => block.node.level === undefined)))
  ) {
    return;
  }

  editor.update((tx) => {
    if (!tx.run(turnIntoLeaf, leafInput(editor, format))) {
      tx.refuse('turn-into-cancelled');
    }
  });
};

/**
 * The formats the editor refuses for the selection. Each one is a dry run, so
 * call it only while a menu is open. The current format stays selectable when
 * enabled, though turning into it changes nothing.
 */
export const getRefusedLeafFormats = (
  editor: Editor,
  formats: readonly LeafFormat[]
) =>
  formats.filter(
    (format) =>
      !isLeafFormatAvailable(editor, format) ||
      (!isLeafFormatActive(editor, format) &&
        !editor.can((tx) => {
          if (!tx.run(turnIntoLeaf, leafInput(editor, format))) {
            tx.refuse('turn-into-refused');
          }
        }))
  );

/** The shortcut a leaf format's plugin binds, when its kit binds one. */
export const getLeafFormatShortcutKeys = (
  editor: Editor,
  format: LeafFormat
): readonly string[] | undefined => {
  if (format === 'text') {
    return hasPlugin(editor, ParagraphPlugin)
      ? pluginShortcuts(editor, ParagraphPlugin).find(
          (shortcut) => shortcut.name === 'toggle'
        )?.keys
      : undefined;
  }

  const level = headingLevelOf(format);
  return level !== undefined && hasPlugin(editor, HeadingPlugin)
    ? pluginShortcuts(editor, HeadingPlugin).find(
        (shortcut) => shortcut.name === `toggleHeading${level}`
      )?.keys
    : undefined;
};

export const toggleBlockquote = (editor: Editor) => {
  editor.update((tx) => {
    if (!blockquoteToggle(tx)) {
      tx.refuse('blockquote-refused');
    }
    if (hasPlugin(editor, ListPlugin)) {
      listClear(tx, { preserveProps: true });
    }
  });
};
