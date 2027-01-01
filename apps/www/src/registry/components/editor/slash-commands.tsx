'use client';

import { cn } from 'cn';
import {
  AudioLinesIcon,
  BookmarkIcon,
  CalendarIcon,
  CheckSquareIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsRightIcon,
  Code2Icon,
  Columns2Icon,
  Columns3Icon,
  CopyIcon,
  FileUpIcon,
  FilmIcon,
  FrameIcon,
  HashIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  Heading4Icon,
  Heading5Icon,
  Heading6Icon,
  ImageIcon,
  LightbulbIcon,
  ListChecksIcon,
  ListIcon,
  ListOrderedIcon,
  MinusIcon,
  PenLineIcon,
  PenToolIcon,
  QuoteIcon,
  RadicalIcon,
  SquareIcon,
  SuperscriptIcon,
  TableIcon,
  TableOfContentsIcon,
  Trash2Icon,
  TypeIcon,
} from 'lucide-react';
import {
  type Anchor,
  blockOf,
  BlockquotePlugin,
  blockquoteToggle,
  blockquoteUpsert,
  calloutToggle,
  calloutUpsert,
  codeBlockToggle,
  codeBlockUpsert,
  columnGroupToggle,
  columnGroupUpsert,
  dateInsert,
  detailsToggle,
  detailsUpsert,
  detailsWrap,
  type ElementNode,
  elementOf,
  equationUpsert,
  findAbove,
  FontBackgroundColorPlugin,
  fontBackgroundColorValue,
  FontColorPlugin,
  fontColorValue,
  footnoteInsert,
  getPluginStore,
  getPluginViewStore,
  hasPlugin,
  HeadingPlugin,
  headingSetLevel,
  headingUpsert,
  HorizontalRulePlugin,
  horizontalRuleUpsert,
  inlineEquationInsert,
  insertBlocks,
  isElementNode,
  isTextNode,
  listClear,
  ListPlugin,
  listUpsert,
  ParagraphPlugin,
  paragraphUpsert,
  pluginElementType,
  point,
  rangeOf,
  removeNode,
  replace,
  select,
  selectionOf,
  setMark,
  setProps,
  type Span,
  span,
  textOf,
  tocUpsert,
  type Transaction,
  widthOf,
} from 'platejs';
import { focusEditor, getEditableElement } from 'platejs/dom';
import {
  AudioPlugin,
  FilePlugin,
  ImagePlugin,
  MediaEmbedPlugin,
  VideoPlugin,
} from 'platejs/media';
import {
  type CommandRegistryApi,
  createCommandRegistry,
  type Editor,
  getActiveCombobox,
} from 'platejs/react';
import {
  type UploadKind,
  UploadPlugin,
  type UploadPluginState,
  uploadUpsert,
} from 'platejs/upload';
import * as React from 'react';

import type { CommandArgument } from '@/registry/components/editor/command-arguments';
import {
  MediaUrlPlugin,
  type MediaUrlTarget,
  openMediaUrlDialog,
} from '@/registry/components/editor/media-url-dialog';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  NAMED_COLORS,
  recordRecentEditorColor,
} from '@/registry/lib/editor-colors';
import {
  hasOptionalContribution,
  insertOptionalAIBlock,
  insertOptionalBoard,
  insertOptionalField,
  isEditorPreviewMode,
  openOptionalAI,
  upsertOptionalTable,
} from '@/registry/lib/editor-facets';
import {
  applyLeafFormat,
  getConfiguredHeadingLevels,
  getLeafFormatLabel,
  isLeafFormatActive,
} from '@/registry/lib/turn-into-block';

import { SLASH_KEY } from './slash-kit';

export { SLASH_KEY };

type Try = (editor: Editor, tx: Transaction) => boolean | void;

export type SlashMenuItem = {
  arguments?: readonly CommandArgument[];
  /**
   * The block an `onClick` insert places later, such as media a URL dialog
   * asks for. The menu dry-runs it to disable the item.
   */
  block?: (editor: Editor) => ElementNode | undefined;
  /** Dry run that tells whether the item can run, in place of `onSelect`. */
  canRun?: Try;
  description?: string;
  focusEditor?: boolean;
  icon: React.ReactNode;
  isAvailable?: (editor: Editor) => boolean;
  keywords?: readonly string[];
  label: string;
  shortcut?: string;
  onClick?: (editor: Editor) => void;
  onRun?: (
    editor: Editor,
    tx: Transaction,
    args: Record<string, string>
  ) => boolean | void;
  onSelect?: Try;
};

export type SlashMenuGroup = {
  group: string;
  items: readonly SlashMenuItem[];
};

/**
 * A slash menu item an app adds through `SlashPlugin`'s `items` state. It joins
 * the group with the same name, starts a new group at the top of the menu, or
 * replaces a built-in item that shares its `label`.
 */
export type SlashItem = Omit<SlashMenuItem, 'icon'> & {
  group: string;
  icon: () => React.ReactNode;
};

/** What an item puts in the page: a plugin's block, or a node type. */
type Target = Readonly<{ key: string }> | string;
type Level = 1 | 2 | 3 | 4 | 5 | 6;

/** Plugins this file must not import, by the contribution that stands in for them. */
const OPTIONAL: Readonly<Record<string, string>> = {
  ai: 'ai.open',
  aiBlock: 'ai.insertBlock',
  board: 'board.insert',
  field: 'field.insertDefault',
  table: 'table.upsert',
};
// Strings also name raw schema nodes. Keyed targets resolve configured plugin types.
const CALLOUT_TARGET = { key: 'callout' };
const CODE_BLOCK_TARGET = { key: 'codeBlock' };
const COLUMN_GROUP_TARGET = { key: 'columnGroup' };
const COLUMN_ITEM_TARGET = { key: 'column' };
const DATE_TARGET = { key: 'date' };
const DETAILS_TARGET = { key: 'details' };
const DETAILS_SUMMARY_TARGET = { key: 'detailsSummary' };
const EQUATION_TARGET = { key: 'equation' };
const FOOTNOTE_TARGET = { key: 'footnote' };
const INLINE_EQUATION_TARGET = { key: 'inlineEquation' };
const TOC_TARGET = { key: 'toc' };
const SELECT = { select: true } as const;
const TAB_ITEM = 'inline_tab_item';
export const TURN_INTO = 'Turn into ';

const isNodeType = (target: Target): target is string =>
  typeof target === 'string' && !(target in OPTIONAL);
const typeOf = (reader: Editor | Transaction, target: Target) =>
  isNodeType(target) ? target : pluginElementType(reader, target);
const isInstalled = (editor: Editor, target: Target) =>
  isNodeType(target)
    ? !!editor.state.schema.nodes[target]
    : hasPlugin(editor, target) &&
      (typeof target !== 'string' ||
        hasOptionalContribution(editor, OPTIONAL[target]));
export const isInside = (editor: Editor, target: Target) => {
  const range = rangeOf(selectionOf(editor));
  if (!range || !isInstalled(editor, target)) return false;
  const type = typeOf(editor, target);

  return !!findAbove(editor, (node) => node.type === type, range.anchor);
};
const isTitle = (editor: Editor, reader: Editor | Transaction = editor) =>
  hasPlugin(editor, DETAILS_SUMMARY_TARGET) &&
  blockOf(reader)?.node.type === typeOf(editor, DETAILS_SUMMARY_TARGET);
export const isPlain = (node: ElementNode) =>
  node.children.every((child) => isTextNode(child));
const emptyOf = (type: string): ElementNode => ({
  children: [{ text: '' }],
  type,
});
const paragraphOf = (editor: Editor) =>
  emptyOf(
    hasPlugin(editor, ParagraphPlugin)
      ? typeOf(editor, ParagraphPlugin)
      : 'paragraph'
  );

/** Puts a block in place of an empty one or after the current one, with the caret in it. */
export const putBlock = (
  tx: Transaction,
  node: ElementNode,
  replaceEmpty = true
) => {
  const block = blockOf(tx);
  if (!block) {
    const size = tx.state.doc.size();
    insertBlocks(tx, [node], point(size));
    select(tx, point(size + 1));
    return true;
  }
  const { at, key, root } = block;
  const end = at + widthOf(tx.state, block.node);
  const isInstead =
    replaceEmpty && isPlain(block.node) && textOf(tx, key) === '';
  if (isInstead) replace(tx, at, end, root, [node]);
  else insertBlocks(tx, [node], key, 'after');
  select(tx, point((isInstead ? at : end) + 1, root));
  return true;
};

/** The smallest node of a type that the schema takes. */
const smallest = (editor: Editor, type: string): ElementNode => {
  const { content, void: isVoid } = editor.state.schema.nodes[type] ?? {};
  const inside = [...new Set(isVoid ? [] : content?.match(/[\w-]+/g))];
  if (inside.length === 0 || inside.includes('text')) return emptyOf(type);

  return {
    children: inside.map((each) =>
      each === 'block' ? paragraphOf(editor) : smallest(editor, each)
    ),
    type,
  };
};

/** Where an item puts its block. The `title` ones also work on the title of a details block. */
type Fit = 'insert' | 'insert-title' | 'turn' | 'turn-title';

/**
 * Tries a small block where an item would put its own, because a try of the
 * whole item costs several times more.
 */
const tryBlock = (editor: Editor, tx: Transaction, type: string, fit: Fit) => {
  const block = blockOf(tx);
  const { nodes } = editor.state.schema;
  if (!block || !nodes[type]) return false;
  const { at, key, node, root } = block;
  if (nodes[type].inline) {
    return !nodes[node.type]?.void && nodes[node.type]?.content !== 'text*';
  }
  const inTitle = isTitle(editor, tx);
  if (inTitle && fit.endsWith('title')) return true;

  // The text of an open menu is still there, and the item takes it away.
  const typed = getActiveCombobox(editor)?.match.range;
  const rest = textOf(tx, key).length - (typed ? textOf(tx, typed).length : 0);
  const isInstead =
    fit.startsWith('turn') || (!inTitle && isPlain(node) && rest <= 0);
  const end = at + widthOf(tx.state, node);
  const small = smallest(editor, type);
  replace(tx, isInstead ? at : end, end, root, [small], 'precise');
  return true;
};

const tries = new Map<string, Try>();
/** One function for each block and place, so that the registry tries it once for all of its items. */
const fits = (target: Target, fit: Fit): Try => {
  const id = `${fit}:${typeof target === 'string' ? target : target.key}`;
  const run =
    tries.get(id) ??
    ((editor, tx) => tryBlock(editor, tx, typeOf(editor, target), fit));
  tries.set(id, run);

  return run;
};

/**
 * Toggle heading N: a details block whose summary has heading level N. On a
 * summary it only changes the level. Elsewhere it inserts (`upsert`) or wraps
 * the selected blocks (`wrap`) in a details block, then sets the level on that
 * block's summary alone, so the wrapped body blocks keep their own types.
 */
export const applyToggleHeading = (
  editor: Editor,
  tx: Transaction,
  level: Level,
  mode: 'insert' | 'turn-into'
): boolean => {
  const block = blockOf(tx);
  if (block && isTitle(editor, tx)) {
    if (block.node.level === level) tx.refuse('same-toggle-level');
    setProps(tx, block.key, { level });
    return true;
  }
  if (!(mode === 'insert' ? detailsUpsert(tx, {}, SELECT) : detailsWrap(tx))) {
    return false;
  }

  const anchor = rangeOf(tx.state.selection)?.anchor;
  const type = typeOf(editor, DETAILS_TARGET);
  const details = anchor && findAbove(tx, (node) => node.type === type, anchor);
  const summary =
    details &&
    tx.state.doc
      .resolve(point(details.at + 2, details.root))
      .map(({ key }) => elementOf(tx, key))
      .find(
        (each) => each?.node.type === typeOf(editor, DETAILS_SUMMARY_TARGET)
      );
  if (!summary) return false;
  setProps(tx, summary.key, { level });
  return true;
};

/** Words that find an item besides its label. */
const KEYWORDS: Readonly<Record<string, string>> = {
  '2 columns': 'col|layout',
  '3 columns': 'col|layout',
  AI: 'ask|assistant',
  'AI block': 'ai|ai block|prompt|refresh|summary',
  Audio: 'sound',
  Blockquote: 'citation|blockquote|quote|>',
  Board: 'draw|diagram|sketch|whiteboard|canvas',
  Breadcrumb: 'breadcrumb|path|navigation|location|ancestors',
  'Bulleted list': 'unordered|ul|-',
  Callout: 'note|info|alert|tip',
  'Code block': 'codeblock|```',
  Date: 'time',
  Delete: 'del|remove|trash',
  Details: 'toggle|collapsible|expandable|accordion',
  Divider: 'hr|horizontal rule|line|separator|---',
  Duplicate: 'dup|clone|copy block',
  Embed: 'iframe|youtube|vimeo|tweet|link',
  Equation: 'math|latex|katex|formula|$$',
  File: 'document|attachment',
  Footnote: 'citation|fn|footnote|[^]',
  Image: 'img|picture|photo',
  'Inline Equation': 'math|latex|katex|formula|$',
  'Inline tabs': 'tabs|tabbed|segmented',
  'Numbered list': 'ordered|ol|1',
  Table: 'grid',
  'Table of contents': 'toc',
  Text: 'paragraph',
  'To-do list': 'checklist|task|checkbox|todo|[]',
  Video: 'movie',
  'Web bookmark': 'bookmark|web|link|card|preview|url',
};
const SHORTCUTS: Readonly<Record<string, string>> = {
  Blockquote: '>',
  'Bulleted list': '-',
  'Code block': '```',
  Divider: '---',
  'Numbered list': '1.',
  'To-do list': '[]',
};
/** Their own field or dialog takes the focus. */
const TAKES_FOCUS = new Set([
  ...['AI', 'AI block', 'Audio', 'Embed', 'Equation', 'File', 'Image'],
  ...['Inline Equation', 'Video', 'Web bookmark'],
]);

const item = (
  label: string,
  icon: React.ReactNode,
  more: Partial<SlashMenuItem>
): SlashMenuItem => ({
  focusEditor: TAKES_FOCUS.has(label) ? false : undefined,
  icon,
  keywords: KEYWORDS[label]?.split('|'),
  label,
  shortcut: SHORTCUTS[label],
  ...more,
});

type Placement = Partial<{
  /** What the item puts there, when that is not its own plugin. */
  as: Target;
  fit: Fit;
  when: (editor: Editor) => boolean;
}>;
const insert = (
  label: string,
  icon: React.ReactNode,
  target: Target,
  onSelect: Try,
  { as = target, fit = 'insert', when }: Placement = {}
) =>
  item(label, icon, {
    canRun: fits(as, fit),
    isAvailable: (editor) =>
      isInstalled(editor, target) && (when?.(editor) ?? true),
    onSelect,
  });
const upsert = (
  label: string,
  icon: React.ReactNode,
  plugin: Target,
  run: (
    tx: Transaction,
    props: Record<string, never>,
    options: typeof SELECT
  ) => boolean | void
) => insert(label, icon, plugin, (_, tx) => run(tx, {}, SELECT));

const AI_ICON = <PlateAiIcon still />;
const BULLETED_ICON = <ListIcon className="[&:dir(rtl)]:-scale-x-100" />;
const TOGGLE_ICON = <ChevronRightIcon className="[&:dir(rtl)]:rotate-180" />;
const HEADINGS = {
  1: { icon: <Heading1Icon />, word: 'title' },
  2: { icon: <Heading2Icon />, word: 'subtitle' },
  3: { icon: <Heading3Icon />, word: 'subtitle' },
  4: { icon: <Heading4Icon />, word: 'subheading' },
  5: { icon: <Heading5Icon />, word: 'subheading' },
  6: { icon: <Heading6Icon />, word: 'subheading' },
};

const hasLevel = (editor: Editor, level: Level) =>
  getConfiguredHeadingLevels(editor).includes(level);
const heading = (level: Level): SlashMenuItem => {
  const { icon, word } = HEADINGS[level];
  const shortcut = '#'.repeat(level);
  const run: Try = (editor, tx) =>
    isTitle(editor, tx)
      ? headingSetLevel(tx, level)
      : headingUpsert(tx, { level }, SELECT);
  return {
    ...insert(`Heading ${level}`, icon, HeadingPlugin, run, {
      fit: 'insert-title',
      when: (editor) => hasLevel(editor, level),
    }),
    keywords: [word, `h${level}`, `heading${level}`, shortcut],
    shortcut,
  };
};
const list = (
  label: string,
  icon: React.ReactNode,
  type: 'bulleted' | 'numbered' | 'task'
) => {
  const run: Try = (_, tx) => listUpsert(tx, { type }, SELECT);
  return insert(label, icon, ListPlugin, run, { as: ParagraphPlugin });
};
const toggleHeading = (level: Level): SlashMenuItem => {
  const icon = (
    <span className="flex items-center text-xs leading-none font-semibold">
      <ChevronRightIcon className="size-2.5! [&:dir(rtl)]:rotate-180" />
      {level}
    </span>
  );
  const run: Try = (editor, tx) =>
    applyToggleHeading(editor, tx, level, 'insert');
  return {
    ...insert(`Toggle heading ${level}`, icon, DETAILS_TARGET, run, {
      when: (editor) =>
        hasPlugin(editor, DETAILS_SUMMARY_TARGET) && hasLevel(editor, level),
    }),
    keywords: ['toggle', 'collapsible', `toggle h${level}`, `th${level}`],
  };
};
const columns = (count: 2 | 3) =>
  insert(
    `${count} columns`,
    count === 2 ? <Columns2Icon /> : <Columns3Icon />,
    COLUMN_GROUP_TARGET,
    (_, tx) => columnGroupUpsert(tx, { columns: count }, SELECT),
    // Column groups do not nest.
    { when: (editor) => !isInside(editor, COLUMN_ITEM_TARGET) }
  );
const field = (
  kind: string,
  name: string,
  icon: React.ReactNode,
  words: string
) => {
  const run: Try = (editor, tx) => insertOptionalField(editor, tx, kind, name);
  return {
    ...insert(`${name} field`, icon, 'field', run, {
      when: (editor) =>
        (getPluginStore(editor, 'field').get() as { fillRole?: string | null })
          .fillRole == null,
    }),
    keywords: ['field', 'form', ...words.split('|')],
  };
};

export type ImageFallback = {
  anchor: Anchor | null;
  host: HTMLElement | null;
  /** The anchor holds the typed command, and not the selection. */
  isTyped: boolean;
  replaceEmpty: boolean;
};

/** Opens the slash image fallback dialog in `editor`'s active view. */
export function openSlashImageFallback(
  editor: Editor,
  {
    queryRange,
    replaceEmpty = true,
  }: { queryRange?: Span | null; replaceEmpty?: boolean } = {}
): boolean {
  if (
    editor.readOnly ||
    isEditorPreviewMode(editor) ||
    !hasPlugin(editor, ImagePlugin) ||
    !hasPlugin(editor, SLASH_KEY)
  ) {
    return false;
  }
  const range = queryRange ?? rangeOf(selectionOf(editor));
  const imageFallback: ImageFallback = {
    anchor: range && editor.doc.anchor(range),
    host: getEditableElement(editor),
    isTyped: !!queryRange,
    replaceEmpty,
  };
  getPluginViewStore(editor, SLASH_KEY).set({ imageFallback });

  return true;
}

export const acceptsUpload = (editor: Editor, kind?: UploadKind) => {
  if (!kind || !hasPlugin(editor, UploadPlugin)) return false;
  const state = getPluginStore(editor, UploadPlugin).get() as UploadPluginState;
  return state.upload !== null && state.accept?.(kind) !== null;
};
/** Uploads its kind where the upload plugin takes it, and asks for a URL elsewhere. */
const media = (
  label: string,
  icon: React.ReactNode,
  plugin: MediaUrlTarget,
  kind?: UploadKind
) => {
  const hasFallback = (editor: Editor) =>
    kind === 'image' && hasPlugin(editor, SLASH_KEY);
  return item(label, icon, {
    block: (editor) =>
      acceptsUpload(editor, kind) ? undefined : emptyOf(typeOf(editor, plugin)),
    canRun: fits(UploadPlugin, 'insert'),
    isAvailable: (editor) =>
      hasPlugin(editor, plugin) &&
      (acceptsUpload(editor, kind) ||
        hasFallback(editor) ||
        hasPlugin(editor, MediaUrlPlugin)),
    onClick: (editor) => {
      if (editor.readOnly) return;
      if (acceptsUpload(editor, kind)) focusEditor(editor);
      else if (hasFallback(editor)) openSlashImageFallback(editor);
      else {
        openMediaUrlDialog(editor, plugin, { ...SELECT, replaceEmpty: true });
      }
    },
    onSelect: (editor, tx) =>
      kind && acceptsUpload(editor, kind)
        ? uploadUpsert(tx, { kind }, SELECT)
        : undefined,
  });
};
export const IMAGE_ITEM = media('Image', <ImageIcon />, ImagePlugin, 'image');

// Each label lives in exactly one group, so search never lists it twice.
const INSERTS: readonly SlashMenuGroup[] = [
  {
    group: 'Suggested',
    items: [
      item('AI', AI_ICON, {
        isAvailable: (editor) =>
          isInstalled(editor, 'ai') && !isEditorPreviewMode(editor),
        onClick: (editor) => {
          if (editor.readOnly || isEditorPreviewMode(editor)) return;
          openOptionalAI(editor);
        },
      }),
      insert('Table', <TableIcon />, 'table', upsertOptionalTable),
      upsert('Callout', <LightbulbIcon />, CALLOUT_TARGET, calloutUpsert),
    ],
  },
  {
    group: 'Basic blocks',
    items: [
      insert(
        'Text',
        <TypeIcon />,
        ParagraphPlugin,
        (editor, tx) => {
          const title = isTitle(editor, tx) ? blockOf(tx) : null;
          if (!title) return paragraphUpsert(tx, {}, SELECT);
          setProps(tx, title.key, { level: null });
          return true;
        },
        { fit: 'insert-title' }
      ),
      ...([1, 2, 3] as const).map(heading),
      list('Bulleted list', BULLETED_ICON, 'bulleted'),
      list('Numbered list', <ListOrderedIcon />, 'numbered'),
      list('To-do list', <SquareIcon />, 'task'),
      upsert('Details', TOGGLE_ICON, DETAILS_TARGET, detailsUpsert),
      upsert('Code block', <Code2Icon />, CODE_BLOCK_TARGET, codeBlockUpsert),
      upsert('Blockquote', <QuoteIcon />, BlockquotePlugin, blockquoteUpsert),
      upsert(
        'Divider',
        <MinusIcon />,
        HorizontalRulePlugin,
        horizontalRuleUpsert
      ),
    ],
  },
  {
    group: 'More headings',
    items: [
      ...([4, 5, 6] as const).map(heading),
      ...([1, 2, 3, 4] as const).map(toggleHeading),
    ],
  },
  {
    group: 'Media',
    items: [
      IMAGE_ITEM,
      media('Video', <FilmIcon />, VideoPlugin, 'video'),
      media('Audio', <AudioLinesIcon />, AudioPlugin, 'audio'),
      media('File', <FileUpIcon />, FilePlugin, 'file'),
      media('Embed', <FrameIcon />, MediaEmbedPlugin),
      insert('Web bookmark', <BookmarkIcon />, 'web_bookmark', (_, tx) =>
        putBlock(tx, emptyOf('web_bookmark'))
      ),
    ],
  },
  {
    group: 'Advanced blocks',
    items: [
      upsert(
        'Table of contents',
        <TableOfContentsIcon />,
        TOC_TARGET,
        tocUpsert
      ),
      insert('Breadcrumb', <ChevronsRightIcon />, 'breadcrumb', (_, tx) => {
        // A page keeps one breadcrumb; choosing it again just closes the menu.
        const { doc } = tx.state;
        const nodes = [...doc.nodes(span(0, doc.size()))];
        const isThere = nodes.some(
          (entry) => isElementNode(entry[2]) && entry[2].type === 'breadcrumb'
        );
        return isThere || putBlock(tx, emptyOf('breadcrumb'));
      }),
      ...([2, 3] as const).map(columns),
      insert(
        'Inline tabs',
        <Columns2Icon />,
        'inline_tab_group',
        (editor, tx) => {
          const children = ['Tab 1', 'Tab 2'].map((title) => ({
            children: [paragraphOf(editor)],
            title,
            type: TAB_ITEM,
          }));
          return putBlock(tx, { children, type: 'inline_tab_group' });
        },
        // Tab groups never nest, even through a details or a callout.
        { when: (editor) => !isInside(editor, TAB_ITEM) }
      ),
      insert('AI block', AI_ICON, 'aiBlock', insertOptionalAIBlock, {
        when: (editor) => !isInside(editor, 'aiBlock'),
      }),
      upsert('Equation', <RadicalIcon />, EQUATION_TARGET, equationUpsert),
      insert('Board', <PenToolIcon />, 'board', insertOptionalBoard),
    ],
  },
  {
    group: 'Inline',
    items: [
      upsert('Date', <CalendarIcon />, DATE_TARGET, dateInsert),
      insert('Footnote', <SuperscriptIcon />, FOOTNOTE_TARGET, (_, tx) =>
        footnoteInsert(tx)
      ),
      upsert(
        'Inline Equation',
        <RadicalIcon />,
        INLINE_EQUATION_TARGET,
        inlineEquationInsert
      ),
    ],
  },
  {
    group: 'Fields',
    items: [
      field('signature', 'Signature', <PenLineIcon />, 'signature|sign'),
      field('initials', 'Initials', <PenToolIcon />, 'initials|initial'),
      field('text', 'Text', <TypeIcon />, 'input'),
      field('number', 'Number', <HashIcon />, 'numeric'),
      field('date', 'Date', <CalendarIcon />, 'calendar'),
      field('checkbox', 'Checkbox', <CheckSquareIcon />, 'check|boolean'),
      field('choice', 'Choice', <ChevronDownIcon />, 'select|dropdown'),
      field('multiple', 'Multiple choice', <ListChecksIcon />, 'multi|select'),
    ],
  },
];

const INSERT_ITEMS = INSERTS.flatMap(({ items }) => items);
/**
 * Changes the current block into what the insert item of the same name puts in.
 * It is not there for what the block already is.
 */
const turn = (
  label: string,
  target: Target,
  words: string,
  run: (tx: Transaction, editor: Editor) => boolean | void,
  {
    fit = 'turn',
    isNow = (editor) => isInside(editor, target),
  }: { fit?: Fit; isNow?: (editor: Editor) => boolean } = {}
): SlashMenuItem => {
  const from = INSERT_ITEMS.find((each) => each.label === label);
  return {
    canRun: fits(target, fit),
    icon: from?.icon,
    isAvailable: (editor) => !!from?.isAvailable?.(editor) && !isNow(editor),
    keywords: [
      'convert',
      ...words
        .split('|')
        .flatMap((word) => [`turn ${word}`, `turn${word.replaceAll(' ', '')}`]),
    ],
    label: `${TURN_INTO}${label}`,
    onSelect: (editor, tx) => run(tx, editor),
  };
};
const LEAF_WORDS = [
  ['text', 'text|paragraph|p'],
  ...([1, 2, 3, 4, 5, 6] as const).map(
    (level) =>
      [`heading-${level}`, `h${level}|${HEADINGS[level].word}`] as const
  ),
  ['bulleted', 'bullet|ul|unordered'],
  ['numbered', 'numbered|number|ol|ordered'],
  ['task', 'todo|checklist|check|task'],
] as const;
const TURNS: readonly SlashMenuItem[] = [
  ...LEAF_WORDS.map(([format, words]) =>
    turn(
      getLeafFormatLabel(format),
      format.startsWith('heading') ? HeadingPlugin : ParagraphPlugin,
      words,
      (tx) => applyLeafFormat(tx, format, hasPlugin(tx, ListPlugin)),
      {
        fit: 'turn-title',
        isNow: (editor) =>
          isLeafFormatActive(editor, format) &&
          (format !== 'text' || !isInside(editor, CODE_BLOCK_TARGET)),
      }
    )
  ),
  turn('Details', DETAILS_TARGET, 'toggle|details|collapsible', (tx) =>
    detailsToggle(tx)
  ),
  ...([1, 2, 3, 4] as const).map((level) =>
    turn(
      `Toggle heading ${level}`,
      DETAILS_TARGET,
      `toggle h${level}|th${level}|toggle heading|h${level}`,
      (tx, editor) => applyToggleHeading(editor, tx, level, 'turn-into'),
      {
        fit: 'turn-title',
        isNow: (editor) =>
          isTitle(editor) && blockOf(editor)?.node.level === level,
      }
    )
  ),
  turn('Code block', CODE_BLOCK_TARGET, 'code|codeblock', (tx) => {
    codeBlockToggle(tx);
  }),
  turn('Blockquote', BlockquotePlugin, 'quote|blockquote', (tx) => {
    const toggled = blockquoteToggle(tx);
    if (toggled && hasPlugin(tx, ListPlugin)) listClear(tx);
    return toggled;
  }),
  turn('Callout', CALLOUT_TARGET, 'callout|note', (tx) => calloutToggle(tx)),
  ...([2, 3] as const).map((count) =>
    turn(
      `${count} columns`,
      COLUMN_GROUP_TARGET,
      `${count} col|${count} columns|col`,
      (tx) => columnGroupToggle(tx, { columns: count })
    )
  ),
];

const canPaint: Try = (editor, tx) => {
  const type = blockOf(tx)?.node.type;
  return (
    !!type &&
    !editor.state.schema.nodes[type]?.void &&
    !isInside(editor, CODE_BLOCK_TARGET)
  );
};
/** Colors the whole block, or what is typed next in an empty one. */
const paint = (kind: 'background' | 'text', label: string, value?: string) => {
  const isText = kind === 'text';
  const plugin = isText ? FontColorPlugin : FontBackgroundColorPlugin;
  const icon = (
    <span
      className={
        isText
          ? 'text-xs leading-none font-semibold text-foreground'
          : cn(
              'size-3.5 rounded-[3px] border',
              value ? 'border-foreground/15' : 'border-border/80 bg-background'
            )
      }
      style={isText ? { color: value } : { backgroundColor: value }}
    >
      {isText && 'A'}
    </span>
  );
  return item(label, icon, {
    canRun: canPaint,
    isAvailable: (editor) => hasPlugin(editor, plugin),
    keywords: [
      ...(isText ? ['text color'] : ['background', 'highlight', 'bg']),
      ...['color', label.split(' ')[0].toLowerCase()],
      ...(value ? [] : ['reset', `clear ${isText ? 'color' : 'background'}`]),
    ],
    onSelect: (_, tx) => {
      const current = blockOf(tx);
      if (!current) return false;
      const { at, key, node, root } = current;
      const inside = span(at + 1, at + widthOf(tx.state, node) - 1, root);
      const mark = isText ? 'color' : 'backgroundColor';
      setMark(tx, mark, value ?? null, textOf(tx, key) ? inside : undefined);
      return true;
    },
  });
};

const GROUPS: readonly SlashMenuGroup[] = [
  ...INSERTS,
  { group: 'Turn into', items: TURNS },
  {
    group: 'Actions',
    items: [
      item('Duplicate', <CopyIcon />, {
        onSelect: (_, tx) => {
          const current = blockOf(tx);
          return !!current && putBlock(tx, current.node, false);
        },
      }),
      item('Delete', <Trash2Icon />, {
        onSelect: (_, tx) => {
          const current = blockOf(tx);
          if (current) removeNode(tx, current.key);
          return !!current;
        },
      }),
    ],
  },
  {
    group: 'Color',
    items: (['text', 'background'] as const).flatMap((kind) => [
      paint(kind, `Default ${kind}`),
      ...NAMED_COLORS.filter((color) => color.kind === kind).map(
        ({ label, value }) => paint(kind, label, value)
      ),
    ]),
  },
];

/**
 * Adds a color item to the recently used colors. The caret must carry the
 * color, so a refused or vetoed command records nothing.
 */
export const recordSlashColor = (
  editor: Editor,
  modelEditor: Editor,
  { label }: SlashMenuItem
) => {
  const color = NAMED_COLORS.find((each) => each.label === label);
  if (!color) return;
  const isText = color.kind === 'text';
  if (
    hasPlugin(editor, isText ? FontColorPlugin : FontBackgroundColorPlugin) &&
    (isText ? fontColorValue : fontBackgroundColorValue)(editor) === color.value
  ) {
    recordRecentEditorColor(modelEditor, color);
  }
};

type Catalog = Readonly<{
  groups: readonly SlashMenuGroup[];
  registry: CommandRegistryApi;
}>;
export const NO_ITEMS: readonly SlashItem[] = [];
const catalogs = new WeakMap<readonly SlashItem[], Catalog>();

const mergeGroups = (appItems: readonly SlashItem[]) => {
  const app = new Map(appItems.map((each) => [each.label, each]));
  const inGroup = (name: string): SlashMenuItem[] =>
    [...app.values()].flatMap(({ group, icon: ItemIcon, ...rest }) =>
      group === name ? { ...rest, icon: <ItemIcon /> } : []
    );
  const names = GROUPS.map(({ group }) => group);
  const own = [...app.values()].map(({ group }) => group);

  return [
    ...new Set([...own.filter((group) => !names.includes(group)), ...names]),
  ].map((group): SlashMenuGroup => {
    const builtIn = GROUPS.find((each) => each.group === group)?.items ?? [];
    const labels = new Set(builtIn.map(({ label }) => label));
    const added = inGroup(group);
    return {
      group,
      items: [
        ...builtIn.flatMap((each) =>
          app.has(each.label)
            ? added.filter(({ label }) => label === each.label)
            : each
        ),
        ...added.filter(({ label }) => !labels.has(label)),
      ],
    };
  });
};

/**
 * Runs an item in an open update. Refuses in a review preview, even when the
 * menu or form it comes from was open before.
 */
export const runSlashItem = (
  editor: Editor,
  tx: Transaction,
  { onRun, onSelect }: SlashMenuItem,
  args?: Record<string, string>
): boolean =>
  !editor.readOnly &&
  !isEditorPreviewMode(editor) &&
  (args ? onRun?.(editor, tx, args) : onSelect?.(editor, tx)) !== false;

/** The items for an app's own ones, as commands that the registry can try and run. */
const catalogOf = (appItems: readonly SlashItem[]): Catalog => {
  const known = catalogs.get(appItems);
  if (known) return known;
  const groups = mergeGroups(appItems);
  const registry = createCommandRegistry();
  const probes = new Map<Try, string>();
  let order = 0;
  for (const { group, items } of groups) {
    for (const each of items) {
      const { block: blockLater, label, onSelect } = each;
      const own = each.canRun ?? onSelect;
      const canRun: Try | undefined = blockLater
        ? (editor, tx) => {
            const type = blockLater(editor)?.type;
            return type
              ? tryBlock(editor, tx, type, 'insert')
              : own?.(editor, tx);
          }
        : own;
      if (canRun && !probes.has(canRun)) probes.set(canRun, label);
      order += 1;
      registry.registerCommand({
        args: each.arguments,
        canRun,
        id: label,
        probe: canRun && probes.get(canRun),
        run: (editor, tx, args) => runSlashItem(editor, tx, each, args),
        surfaces: [
          {
            group,
            order,
            surface: 'slash',
            when: { key: label, kind: 'truthy' },
          },
        ],
        title: label,
      });
    }
  }
  const catalog = { groups, registry };
  catalogs.set(appItems, catalog);

  return catalog;
};

/**
 * Resolves the available `SlashPlugin` groups for the current editor selection
 * (respecting locks, Suggesting mode, read-only, review previews, schema
 * placement, and `editor.can` dry-runs). Used by `EditorCommandBar` so
 * `Cmd+Shift+K` stays available when the caret rests on inline code or inside
 * a code block.
 */
export function getAvailableSlashGroups(
  editor: Editor,
  appItems: readonly SlashItem[] = NO_ITEMS
): readonly SlashMenuGroup[] {
  const { groups, registry } = catalogOf(appItems);
  const available: Record<string, boolean> = {};
  for (const { isAvailable, label } of groups.flatMap(({ items }) => items)) {
    available[label] = isAvailable?.(editor) ?? true;
  }
  const enabled = new Set(
    registry
      .listForSurface(editor, 'slash', available)
      .flatMap((row) => (row.enabled ? row.def.id : []))
  );
  // An item that changes nothing by itself also works where edits are refused,
  // except when it explicitly vetoes or the editor is in a review preview.
  const isShown = ({
    block: later,
    canRun,
    label,
    onRun,
    onSelect,
  }: SlashMenuItem) =>
    enabled.has(label) ||
    (!isEditorPreviewMode(editor) &&
      available[label] &&
      !later &&
      !canRun &&
      !onRun &&
      !onSelect);

  return groups
    .map(({ group, items }) => ({ group, items: items.filter(isShown) }))
    .filter(({ items }) => items.length > 0);
}
