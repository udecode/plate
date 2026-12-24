import {
  BaseBlockquotePlugin,
  BaseHeadingPlugin,
  BaseListPlugin,
  BaseParagraphPlugin,
  defineCommand,
  type ElementNode,
  type ListType,
  type PluginTransaction,
  isTextSelection,
  selectionNodes,
  selectionRoot,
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
  const heading = editor.plugin(BaseHeadingPlugin);

  return heading.installed ? heading.store.get().levels : EMPTY_HEADING_LEVELS;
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
  entries: ReturnType<Editor['read']['nodes']['blocks']>
) => {
  const quote = editor.plugin(BaseBlockquotePlugin);

  return (
    quote.installed &&
    entries.length > 0 &&
    entries.every(
      ([node, path]) =>
        node.type === quote.schema.type ||
        !!editor.read.nodes.above({
          at: path,
          type: BaseBlockquotePlugin,
        })
    )
  );
};

export const readBlocks = (
  editor: Editor,
  mode: 'highest' | 'lowest' = 'highest'
): ReturnType<Editor['read']['nodes']['blocks']> => {
  const selection = editor.read.selection();

  if (
    !selection ||
    (isTextSelection(selection) && !editor.read.selection.isValid(selection))
  ) {
    return [];
  }

  return editor.read.nodes.blocks({ mode });
};

export const getLeafFormat = (
  editor: Editor,
  node: ElementNode
): LeafFormat => {
  const list = editor.plugin(BaseListPlugin);

  if (list.installed && node.listType) {
    if (node.listType === 'numbered') return 'numbered';
    if (node.listType === 'task') return 'task';

    return 'bulleted';
  }

  const heading = editor.plugin(BaseHeadingPlugin);
  const level = heading.installed ? heading.read.level(node) : undefined;

  return level !== undefined && level >= 1 && level <= 6
    ? `heading-${level as 1 | 2 | 3 | 4 | 5 | 6}`
    : 'text';
};

export const isLeafFormatActive = (editor: Editor, value: LeafFormat) => {
  const entries = readBlocks(editor, 'lowest');

  return (
    entries.length > 0 &&
    entries.every(([node]) => getLeafFormat(editor, node) === value)
  );
};

const LIST_TYPES = new Set<LeafFormat>(['bulleted', 'numbered', 'task']);

const isListFormat = (format: LeafFormat): format is ListType =>
  LIST_TYPES.has(format);

const headingLevelOf = (format: LeafFormat) =>
  format.startsWith('heading-')
    ? (Number(format.slice('heading-'.length)) as 1 | 2 | 3 | 4 | 5 | 6)
    : undefined;

/** Applies a leaf block format inside an active transaction. */
export const applyLeafFormat = (
  tx: Omit<PluginTransaction, 'command' | 'dom' | 'history' | 'plugins'>,
  format: LeafFormat,
  listInstalled: boolean
) => {
  if (isListFormat(format)) {
    const selection = tx.selection();

    if (!selection) return false;

    const root = selectionRoot(selection);
    const [first, ...rest] = tx.nodes
      .blocks({ mode: 'lowest' })
      .map(([, path]) => path);

    if (
      first &&
      !tx.blocks.reset({
        at: selectionNodes([first, ...rest], {
          mode: 'block',
          ...(root ? { root } : {}),
        }),
        unset: ['level'],
      })
    ) {
      return false;
    }

    return tx.plugin(BaseListPlugin).set({ type: format });
  }

  const level = headingLevelOf(format);
  const applied =
    level === undefined
      ? tx.blocks.reset({ unset: ['level'] })
      : tx.plugin(BaseHeadingPlugin).setLevel(level);

  if (applied && listInstalled) {
    tx.plugin(BaseListPlugin).clear(
      level !== undefined ? { preserveProps: true } : undefined
    );
  }

  return applied;
};

/**
 * Turn the selected leaf blocks into a format. `editor.can.command` asks
 * whether the editor admits it: a lock, the schema, read-only or Suggesting
 * can refuse it.
 */
export const turnIntoLeaf = defineCommand<
  Readonly<{ format: LeafFormat; listInstalled: boolean }>
>('turn-into:leaf', {
  build: ({ input: { format, listInstalled }, state }) => {
    let applied = false;
    const result = state.transaction((tx) => {
      applied = applyLeafFormat(tx, format, listInstalled);
    });

    return applied ? result : false;
  },
  locate: false,
});

export const isLeafFormatAvailable = (editor: Editor, format: LeafFormat) => {
  if (isListFormat(format)) return editor.plugin(BaseListPlugin).installed;

  const level = headingLevelOf(format);

  if (level === undefined) return true;

  const heading = editor.plugin(BaseHeadingPlugin);

  return heading.installed && heading.store.get().levels.includes(level);
};

const leafInput = (editor: Editor, format: LeafFormat) => ({
  format,
  listInstalled: editor.plugin(BaseListPlugin).installed,
});

export const setLeafFormat = (
  editor: Editor,
  format: LeafFormat,
  { skipIfActive = false }: { skipIfActive?: boolean } = {}
) => {
  if (
    editor.read.view.isReadOnly() ||
    !isLeafFormatAvailable(editor, format) ||
    (skipIfActive &&
      !isListFormat(format) &&
      isLeafFormatActive(editor, format) &&
      (format !== 'text' ||
        readBlocks(editor, 'lowest').every(
          ([node]) => node.level === undefined
        )))
  ) {
    return;
  }

  editor.update.command(turnIntoLeaf, leafInput(editor, format));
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
        !editor.can.command(turnIntoLeaf, leafInput(editor, format)))
  );

/** The shortcut a leaf format's plugin binds, when its kit binds one. */
export const getLeafFormatShortcutKeys = (
  editor: Editor,
  format: LeafFormat
) => {
  if (format === 'text') {
    const paragraph = editor.plugin(BaseParagraphPlugin);

    return paragraph.installed ? paragraph.shortcuts.toggle?.keys : undefined;
  }

  const level = headingLevelOf(format);
  const heading = editor.plugin(BaseHeadingPlugin);

  return level !== undefined && heading.installed
    ? heading.shortcuts[`toggleHeading${level}`]?.keys
    : undefined;
};

export const toggleBlockquote = (editor: Editor) => {
  editor.update((tx) => {
    if (
      tx.plugin(BaseBlockquotePlugin).toggle() &&
      editor.plugin(BaseListPlugin).installed
    ) {
      tx.plugin(BaseListPlugin).clear({ preserveProps: true });
    }
  });
};
