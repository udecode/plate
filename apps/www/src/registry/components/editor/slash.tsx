'use client';

import { cn } from 'cn';
import {
  AudioLinesIcon,
  BookmarkIcon,
  CalendarIcon,
  ChevronRightIcon,
  ChevronsRightIcon,
  Code2,
  Columns2Icon,
  Columns3Icon,
  CopyIcon,
  FileUpIcon,
  FilmIcon,
  FrameIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  Heading4Icon,
  Heading5Icon,
  Heading6Icon,
  ImageIcon,
  LightbulbIcon,
  ListIcon,
  ListOrdered,
  MinusIcon,
  PenToolIcon,
  Quote,
  RadicalIcon,
  SparklesIcon,
  Square,
  SuperscriptIcon,
  Table,
  TableOfContentsIcon,
  Trash2Icon,
  TypeIcon,
} from 'lucide-react';
import {
  type Anchor,
  BaseBlockquotePlugin,
  BaseCodeBlockPlugin,
  BaseCodePlugin,
  BaseHeadingPlugin,
  BaseHorizontalRulePlugin,
  BaseListPlugin,
  BaseParagraphPlugin,
  type Element as PlateElement,
  ElementApi,
  type PluginTransaction,
  type Path,
  PathApi,
  type Range,
  RangeApi,
  SelectionApi,
} from 'platejs';
import { AIPlugin } from 'platejs/ai/react';
import { BaseBoardPlugin } from 'platejs/board';
import { BaseCalloutPlugin } from 'platejs/callout';
import { BaseColumnGroupPlugin, BaseColumnItemPlugin } from 'platejs/column';
import { BaseDatePlugin } from 'platejs/date';
import { BaseDetailsPlugin, BaseDetailsSummaryPlugin } from 'platejs/details';
import { BaseFootnotePlugin } from 'platejs/footnote';
import { BaseEquationPlugin, BaseInlineEquationPlugin } from 'platejs/math';
import {
  BaseAudioPlugin,
  BaseFilePlugin,
  BaseImagePlugin,
  BaseMediaEmbedPlugin,
  BaseVideoPlugin,
} from 'platejs/media';
import {
  type EditableSiblingProps,
  type Editor,
  definePlugin,
  useEditor,
  usePluginStore,
} from 'platejs/react';
import { BaseTablePlugin } from 'platejs/table';
import { BaseTocPlugin } from 'platejs/toc';
import { BaseUploadPlugin, type UploadKind } from 'platejs/upload';
import * as React from 'react';
import { createPortal } from 'react-dom';

import {
  applyLeafFormat,
  isLeafFormatActive,
  type LeafFormat,
} from '@/registry/lib/turn-into-block';

import { BaseAiBlockPlugin } from './ai-block-plugin';
import { BaseBreadcrumbBlockPlugin } from './breadcrumb-plugin';
import { CommandArgumentPopover } from './command-argument-popover';
import {
  type CommandArgument,
  matchParameterizedCommand,
} from './command-arguments';
import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxGroupLabel,
  InlineComboboxItem,
  rankOptions,
  useInlineComboboxDismiss,
  useInlineComboboxMatch,
  useInlineComboboxQuery,
} from './inline-combobox';
import {
  BaseInlineTabGroupPlugin,
  INLINE_TAB_ITEM_TYPE,
} from './inline-tabs-plugin';
import { MediaUrlPlugin, type MediaUrlTarget } from './media-url-dialog';
import { BaseWebBookmarkPlugin } from './web-bookmark-plugin';

type CanTransaction = Omit<PluginTransaction, 'dom' | 'history' | 'plugins'>;

export type SlashMenuItem = {
  arguments?: readonly CommandArgument[];
  /**
   * The block an `onClick` insert places later, such as media a URL dialog
   * asks for. The menu dry-runs it to disable the item.
   */
  block?: (editor: Editor) => PlateElement | undefined;
  /** Optional dry-run probe for parameterized `onRun` items. */
  canRun?: (editor: Editor, tx: CanTransaction) => boolean | void;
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
    tx: CanTransaction,
    args: Record<string, string>
  ) => boolean | void;
  onSelect?: (editor: Editor, tx: CanTransaction) => boolean | void;
};

type Item = SlashMenuItem;

const columnsItem = (columns: 2 | 3): Item => ({
  icon: columns === 2 ? <Columns2Icon /> : <Columns3Icon />,
  // Column groups do not nest, so the insert is a no-op inside a column.
  isAvailable: (editor) =>
    editor.plugin(BaseColumnGroupPlugin).installed &&
    !editor.read.nodes.above({ type: BaseColumnItemPlugin }),
  keywords: ['col', 'layout'],
  label: `${columns} columns`,
  onSelect: (_editor, tx) =>
    tx.plugin(BaseColumnGroupPlugin).upsert({ columns }, { select: true }),
});

const acceptsUpload = (editor: Editor, kind: UploadKind) => {
  const upload = editor.plugin(BaseUploadPlugin);

  return upload.installed && upload.store.get('accept', kind) !== null;
};

const mediaUrlBlock = (
  editor: Editor,
  plugin: MediaUrlTarget
): PlateElement => ({
  children: [{ text: '' }],
  type: editor.plugin(plugin).schema.type,
  url: 'https://platejs.org/',
});

// The completion has already removed the query, so the media replaces the
// paragraph it leaves empty.
const openMediaUrl = (editor: Editor, plugin: MediaUrlTarget) => {
  const mediaUrl = editor.plugin(MediaUrlPlugin);

  if (!mediaUrl.installed || editor.read.view.isReadOnly()) return;

  mediaUrl.api.open(plugin, { replaceEmpty: true, select: true });
};

// Uploads the kind when the upload plugin accepts it, and otherwise asks for
// a URL.
const mediaItem = ({
  icon,
  keywords,
  kind,
  label,
  plugin,
}: {
  icon: React.ReactNode;
  keywords: readonly string[];
  kind: UploadKind;
  label: string;
  plugin:
    | typeof BaseAudioPlugin
    | typeof BaseFilePlugin
    | typeof BaseImagePlugin
    | typeof BaseVideoPlugin;
}): Item => ({
  block: (editor) =>
    acceptsUpload(editor, kind) ? undefined : mediaUrlBlock(editor, plugin),
  focusEditor: false,
  icon,
  isAvailable: (editor) =>
    editor.plugin(plugin).installed &&
    (acceptsUpload(editor, kind) || editor.plugin(MediaUrlPlugin).installed),
  keywords,
  label,
  onClick: (editor) => {
    if (!acceptsUpload(editor, kind)) {
      openMediaUrl(editor, plugin);
    } else if (!editor.read.view.isReadOnly()) {
      editor.api.dom.focus();
    }
  },
  onSelect: (editor, tx) =>
    acceptsUpload(editor, kind)
      ? tx.plugin(BaseUploadPlugin).upsert({ kind }, { select: true })
      : undefined,
});

export type SlashMenuGroup = {
  group: string;
  items: readonly SlashMenuItem[];
};

type Group = SlashMenuGroup;

/**
 * A slash menu item an app adds through `SlashPlugin`'s `items` state. It joins
 * the group with the same name, starts a new group after the built-in ones, or
 * replaces a built-in item that shares its `label`.
 */
export type SlashItem = Omit<Item, 'icon'> & {
  group: string;
  icon: () => React.ReactNode;
};

const isTitle = (editor: Editor, tx: CanTransaction) => {
  const summary = editor.plugin(BaseDetailsSummaryPlugin);

  return (
    summary.installed && tx.nodes.block()?.[0].type === summary.schema.type
  );
};

type SlashHeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

const hasHeadingLevel = (editor: Editor, level: SlashHeadingLevel) => {
  const heading = editor.plugin(BaseHeadingPlugin);

  return heading.installed && heading.store.get().levels.includes(level);
};

const upsertHeading = (
  editor: Editor,
  tx: CanTransaction,
  level: SlashHeadingLevel
) => {
  const heading = tx.plugin(BaseHeadingPlugin);

  return isTitle(editor, tx)
    ? heading.setLevel(level)
    : heading.upsert({ level }, { select: true });
};

const hasToggleHeading = (editor: Editor, level: SlashHeadingLevel) =>
  editor.plugin(BaseDetailsPlugin).installed &&
  editor.plugin(BaseDetailsSummaryPlugin).installed &&
  hasHeadingLevel(editor, level);

const summaryLevelAtSelection = (editor: Editor) => {
  const summary = editor.plugin(BaseDetailsSummaryPlugin);
  const block = editor.read.selection() ? editor.read.nodes.block() : undefined;

  return summary.installed && block?.[0].type === summary.schema.type
    ? ((block[0].level as number | undefined) ?? 0)
    : undefined;
};

/**
 * Toggle heading N: a details block whose summary has heading level N. On a
 * summary it only changes the level. Elsewhere it inserts (`upsert`) or wraps
 * the selected blocks (`wrap`) in a details block, then sets the level on that
 * block's summary alone, so the wrapped body blocks keep their own types.
 */
export const applyToggleHeading = (
  editor: Editor,
  tx: CanTransaction,
  level: SlashHeadingLevel,
  mode: 'insert' | 'turn-into'
): boolean => {
  const summaryType = editor.plugin(BaseDetailsSummaryPlugin).schema.type;
  const block = tx.nodes.block();

  if (block?.[0].type === summaryType) {
    if (block[0].level === level) return false;

    tx.nodes.set({ level } as Partial<PlateElement>, { at: block[1] });

    return true;
  }

  const before = tx.selection();
  // Wrapping selected blocks puts the details block where the first one was.
  const firstSelectedPath =
    before && SelectionApi.isNode(before)
      ? before.paths.toSorted(PathApi.compare)[0]
      : undefined;
  const details = tx.plugin(BaseDetailsPlugin);
  const applied =
    mode === 'insert' ? details.upsert({}, { select: true }) : details.wrap();

  if (!applied) return false;

  const detailsType = editor.plugin(BaseDetailsPlugin).schema.type;
  const after = tx.selection();
  const detailsPath = firstSelectedPath
    ? ElementApi.isElementType(
        tx.nodes.get(firstSelectedPath)?.[0],
        detailsType
      )
      ? firstSelectedPath
      : undefined
    : after && !SelectionApi.isNode(after)
      ? tx.nodes.above({
          at: RangeApi.start(after),
          type: BaseDetailsPlugin,
        })?.[1]
      : undefined;

  if (!detailsPath) return false;

  const summaryPath: Path = [...detailsPath, 0];

  if (!ElementApi.isElementType(tx.nodes.get(summaryPath)?.[0], summaryType)) {
    return false;
  }

  tx.nodes.set({ level } as Partial<PlateElement>, { at: summaryPath });

  return true;
};

const HEADING_ICONS: Record<SlashHeadingLevel, React.ReactNode> = {
  1: <Heading1Icon />,
  2: <Heading2Icon />,
  3: <Heading3Icon />,
  4: <Heading4Icon />,
  5: <Heading5Icon />,
  6: <Heading6Icon />,
};

const headingItem = (
  level: SlashHeadingLevel,
  keywords: readonly string[]
): Item => ({
  icon: HEADING_ICONS[level],
  isAvailable: (editor) => hasHeadingLevel(editor, level),
  keywords: [...keywords, `h${level}`, '#'.repeat(level)],
  label: `Heading ${level}`,
  shortcut: '#'.repeat(level),
  onSelect: (editor, tx) => upsertHeading(editor, tx, level),
});

const ToggleHeadingIcon = ({ level }: { level: SlashHeadingLevel }) => (
  <span className="flex items-center text-xs leading-none font-semibold">
    <ChevronRightIcon className="size-2.5! [&:dir(rtl)]:rotate-180" />
    {level}
  </span>
);

const toggleHeadingItem = (level: SlashHeadingLevel): Item => ({
  icon: <ToggleHeadingIcon level={level} />,
  isAvailable: (editor) => hasToggleHeading(editor, level),
  keywords: ['toggle', 'collapsible', `toggle h${level}`, `th${level}`],
  label: `Toggle heading ${level}`,
  onSelect: (editor, tx) => applyToggleHeading(editor, tx, level, 'insert'),
});

const TURN_INTO_PREFIX = 'Turn into ';

const turnIntoToggleHeadingItem = (level: SlashHeadingLevel): Item => ({
  icon: <ToggleHeadingIcon level={level} />,
  isAvailable: (editor) =>
    hasToggleHeading(editor, level) &&
    summaryLevelAtSelection(editor) !== level,
  keywords: ['convert', `turn toggle h${level}`, 'turn toggle heading'],
  label: `${TURN_INTO_PREFIX}Toggle heading ${level}`,
  onSelect: (editor, tx) => applyToggleHeading(editor, tx, level, 'turn-into'),
});

const turnIntoLeafItem = ({
  format,
  icon,
  isInstalled,
  keywords,
  target,
}: {
  format: LeafFormat;
  icon: React.ReactNode;
  isInstalled: (editor: Editor) => boolean;
  keywords: readonly string[];
  target: string;
}): Item => ({
  icon,
  isAvailable: (editor) =>
    isInstalled(editor) && !isLeafFormatActive(editor, format),
  keywords: ['convert', ...keywords],
  label: `${TURN_INTO_PREFIX}${target}`,
  onSelect: (editor, tx) =>
    applyLeafFormat(tx, format, editor.plugin(BaseListPlugin).installed),
});

const turnIntoColumnsItem = (columns: 2 | 3): Item => ({
  icon: columns === 2 ? <Columns2Icon /> : <Columns3Icon />,
  isAvailable: (editor) =>
    editor.plugin(BaseColumnGroupPlugin).installed &&
    !editor.read.nodes.above({ type: BaseColumnItemPlugin }),
  keywords: ['convert', `turn ${columns} col`, `turn ${columns} columns`],
  label: `${TURN_INTO_PREFIX}${columns} columns`,
  onSelect: (_editor, tx) =>
    tx.plugin(BaseColumnGroupPlugin).toggle({ columns }),
});

const groups: Group[] = [
  // Each label lives in exactly one group, so search never lists it twice.
  {
    group: 'Suggested',
    items: [
      {
        focusEditor: false,
        icon: <SparklesIcon />,
        isAvailable: (editor) => editor.plugin(AIPlugin).installed,
        keywords: ['ask', 'assistant'],
        label: 'AI',
        onClick: (editor) => {
          const ai = editor.plugin(AIPlugin);

          if (!ai.installed || editor.read.view.isReadOnly()) return;

          ai.api.show();
        },
      },
      {
        icon: <Table />,
        isAvailable: (editor) => editor.plugin(BaseTablePlugin).installed,
        keywords: ['grid'],
        label: 'Table',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseTablePlugin).upsert({ header: true }, { select: true }),
      },
      {
        icon: <LightbulbIcon />,
        isAvailable: (editor) => editor.plugin(BaseCalloutPlugin).installed,
        keywords: ['note', 'info', 'alert', 'tip'],
        label: 'Callout',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseCalloutPlugin).upsert({}, { select: true }),
      },
    ],
  },
  {
    group: 'Basic blocks',
    items: [
      {
        icon: <TypeIcon />,
        isAvailable: (editor) => editor.plugin(BaseParagraphPlugin).installed,
        keywords: ['paragraph'],
        label: 'Text',
        onSelect: (editor, tx) =>
          isTitle(editor, tx)
            ? tx.blocks.reset({ unset: ['level'] })
            : tx.plugin(BaseParagraphPlugin).upsert({}, { select: true }),
      },
      headingItem(1, ['title']),
      headingItem(2, ['subtitle']),
      headingItem(3, ['subtitle']),
      {
        icon: <ListIcon className="[&:dir(rtl)]:-scale-x-100" />,
        isAvailable: (editor) => editor.plugin(BaseListPlugin).installed,
        keywords: ['unordered', 'ul', '-'],
        label: 'Bulleted list',
        shortcut: '-',
        onSelect: (_editor, tx) =>
          tx
            .plugin(BaseListPlugin)
            .upsert({ type: 'bulleted' }, { select: true }),
      },
      {
        icon: <ListOrdered />,
        isAvailable: (editor) => editor.plugin(BaseListPlugin).installed,
        keywords: ['ordered', 'ol', '1'],
        label: 'Numbered list',
        shortcut: '1.',
        onSelect: (_editor, tx) =>
          tx
            .plugin(BaseListPlugin)
            .upsert({ type: 'numbered' }, { select: true }),
      },
      {
        icon: <Square />,
        isAvailable: (editor) => editor.plugin(BaseListPlugin).installed,
        keywords: ['checklist', 'task', 'checkbox', 'todo', '[]'],
        label: 'To-do list',
        shortcut: '[]',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseListPlugin).upsert({ type: 'task' }, { select: true }),
      },
      {
        icon: <ChevronRightIcon className="[&:dir(rtl)]:rotate-180" />,
        isAvailable: (editor) => editor.plugin(BaseDetailsPlugin).installed,
        keywords: ['toggle', 'collapsible', 'expandable', 'accordion'],
        label: 'Details',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseDetailsPlugin).upsert({}, { select: true }),
      },
      {
        icon: <Code2 />,
        isAvailable: (editor) => editor.plugin(BaseCodeBlockPlugin).installed,
        keywords: ['codeblock', '```'],
        label: 'Code Block',
        shortcut: '```',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseCodeBlockPlugin).upsert({}, { select: true }),
      },
      {
        icon: <Quote />,
        isAvailable: (editor) => editor.plugin(BaseBlockquotePlugin).installed,
        keywords: ['citation', 'blockquote', 'quote', '>'],
        label: 'Blockquote',
        shortcut: '>',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseBlockquotePlugin).upsert({}, { select: true }),
      },
      {
        icon: <MinusIcon />,
        isAvailable: (editor) =>
          editor.plugin(BaseHorizontalRulePlugin).installed,
        keywords: ['hr', 'horizontal rule', 'line', 'separator', '---'],
        label: 'Divider',
        shortcut: '---',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseHorizontalRulePlugin).upsert({}, { select: true }),
      },
      headingItem(4, ['subheading']),
      headingItem(5, ['subheading']),
      headingItem(6, ['subheading']),
      toggleHeadingItem(1),
      toggleHeadingItem(2),
      toggleHeadingItem(3),
      toggleHeadingItem(4),
    ],
  },
  {
    group: 'Media',
    items: [
      mediaItem({
        icon: <ImageIcon />,
        keywords: ['img', 'picture', 'photo'],
        kind: 'image',
        label: 'Image',
        plugin: BaseImagePlugin,
      }),
      mediaItem({
        icon: <FilmIcon />,
        keywords: ['movie'],
        kind: 'video',
        label: 'Video',
        plugin: BaseVideoPlugin,
      }),
      mediaItem({
        icon: <AudioLinesIcon />,
        keywords: ['sound'],
        kind: 'audio',
        label: 'Audio',
        plugin: BaseAudioPlugin,
      }),
      mediaItem({
        icon: <FileUpIcon />,
        keywords: ['document', 'attachment'],
        kind: 'file',
        label: 'File',
        plugin: BaseFilePlugin,
      }),
      {
        block: (editor) => mediaUrlBlock(editor, BaseMediaEmbedPlugin),
        focusEditor: false,
        icon: <FrameIcon />,
        isAvailable: (editor) =>
          editor.plugin(BaseMediaEmbedPlugin).installed &&
          editor.plugin(MediaUrlPlugin).installed,
        keywords: ['iframe', 'youtube', 'vimeo', 'tweet', 'link'],
        label: 'Embed',
        onClick: (editor) => {
          openMediaUrl(editor, BaseMediaEmbedPlugin);
        },
      },
      {
        focusEditor: false,
        icon: <BookmarkIcon />,
        isAvailable: (editor) => editor.plugin(BaseWebBookmarkPlugin).installed,
        keywords: ['bookmark', 'web', 'link', 'card', 'preview', 'url'],
        label: 'Web bookmark',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseWebBookmarkPlugin).insert({}, { select: true }),
      },
    ],
  },
  {
    group: 'Advanced blocks',
    items: [
      {
        icon: <TableOfContentsIcon />,
        isAvailable: (editor) => editor.plugin(BaseTocPlugin).installed,
        keywords: ['toc'],
        label: 'Table of contents',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseTocPlugin).upsert({}, { select: true }),
      },
      {
        icon: <ChevronsRightIcon />,
        isAvailable: (editor) =>
          editor.plugin(BaseBreadcrumbBlockPlugin).installed,
        keywords: ['breadcrumb', 'path', 'navigation', 'location', 'ancestors'],
        label: 'Breadcrumb',
        // A page keeps one breadcrumb; choosing it again just closes the menu.
        onSelect: (_editor, tx) => {
          tx.plugin(BaseBreadcrumbBlockPlugin).upsert({ select: true });
        },
      },
      columnsItem(2),
      columnsItem(3),
      {
        icon: <Columns2Icon />,
        // Tab groups never nest, even through a details or a callout.
        isAvailable: (editor) =>
          editor.plugin(BaseInlineTabGroupPlugin).installed &&
          !editor.read.nodes.above({ type: INLINE_TAB_ITEM_TYPE }),
        keywords: ['tabs', 'tabbed', 'segmented'],
        label: 'Inline tabs',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseInlineTabGroupPlugin).insert(undefined, {
            select: true,
          }),
      },
      {
        // The new block's prompt field takes focus.
        focusEditor: false,
        icon: <SparklesIcon />,
        isAvailable: (editor) =>
          editor.plugin(BaseAiBlockPlugin).installed &&
          !editor.read.nodes.above({ type: BaseAiBlockPlugin }),
        keywords: ['ai', 'ai block', 'prompt', 'refresh', 'summary'],
        label: 'AI block',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseAiBlockPlugin).insert({}, { select: true }),
      },
      {
        focusEditor: false,
        icon: <RadicalIcon />,
        isAvailable: (editor) => editor.plugin(BaseEquationPlugin).installed,
        keywords: ['math', 'latex', 'katex', 'formula', '$$'],
        label: 'Equation',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseEquationPlugin).upsert({}, { select: true }),
      },
      {
        icon: <PenToolIcon />,
        isAvailable: (editor) => editor.plugin(BaseBoardPlugin).installed,
        keywords: ['draw', 'diagram', 'sketch', 'whiteboard', 'canvas'],
        label: 'Board',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseBoardPlugin).insert({}, { select: true }) !== undefined,
      },
    ],
  },
  {
    group: 'Inline',
    items: [
      {
        icon: <CalendarIcon />,
        isAvailable: (editor) => editor.plugin(BaseDatePlugin).installed,
        keywords: ['time'],
        label: 'Date',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseDatePlugin).insert({}, { select: true }),
      },
      {
        icon: <SuperscriptIcon />,
        isAvailable: (editor) => editor.plugin(BaseFootnotePlugin).installed,
        keywords: ['citation', 'fn', 'footnote', '[^]'],
        label: 'Footnote',
        onSelect: (_editor, tx) => tx.plugin(BaseFootnotePlugin).insert(),
      },
      {
        focusEditor: false,
        icon: <RadicalIcon />,
        isAvailable: (editor) =>
          editor.plugin(BaseInlineEquationPlugin).installed,
        keywords: ['math', 'latex', 'katex', 'formula', '$'],
        label: 'Inline Equation',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseInlineEquationPlugin).insert({}, { select: true }),
      },
    ],
  },
  {
    group: 'Turn into',
    items: [
      turnIntoLeafItem({
        format: 'text',
        icon: <TypeIcon />,
        isInstalled: (editor) => editor.plugin(BaseParagraphPlugin).installed,
        keywords: ['turn text', 'turn paragraph', 'turn p'],
        target: 'Text',
      }),
      turnIntoLeafItem({
        format: 'heading-1',
        icon: <Heading1Icon />,
        isInstalled: (editor) => {
          const heading = editor.plugin(BaseHeadingPlugin);

          return heading.installed && heading.store.get().levels.includes(1);
        },
        keywords: ['turn h1', 'turn title'],
        target: 'Heading 1',
      }),
      turnIntoLeafItem({
        format: 'heading-2',
        icon: <Heading2Icon />,
        isInstalled: (editor) => {
          const heading = editor.plugin(BaseHeadingPlugin);

          return heading.installed && heading.store.get().levels.includes(2);
        },
        keywords: ['turn h2', 'turn subtitle'],
        target: 'Heading 2',
      }),
      turnIntoLeafItem({
        format: 'heading-3',
        icon: <Heading3Icon />,
        isInstalled: (editor) => {
          const heading = editor.plugin(BaseHeadingPlugin);

          return heading.installed && heading.store.get().levels.includes(3);
        },
        keywords: ['turn h3', 'turn subtitle'],
        target: 'Heading 3',
      }),
      turnIntoLeafItem({
        format: 'heading-4',
        icon: <Heading4Icon />,
        isInstalled: (editor) => hasHeadingLevel(editor, 4),
        keywords: ['turn h4', 'turn subheading'],
        target: 'Heading 4',
      }),
      turnIntoLeafItem({
        format: 'heading-5',
        icon: <Heading5Icon />,
        isInstalled: (editor) => hasHeadingLevel(editor, 5),
        keywords: ['turn h5', 'turn subheading'],
        target: 'Heading 5',
      }),
      turnIntoLeafItem({
        format: 'heading-6',
        icon: <Heading6Icon />,
        isInstalled: (editor) => hasHeadingLevel(editor, 6),
        keywords: ['turn h6', 'turn subheading'],
        target: 'Heading 6',
      }),
      turnIntoLeafItem({
        format: 'bulleted',
        icon: <ListIcon className="[&:dir(rtl)]:-scale-x-100" />,
        isInstalled: (editor) => editor.plugin(BaseListPlugin).installed,
        keywords: ['turn bullet', 'turn ul', 'turn unordered'],
        target: 'Bulleted list',
      }),
      turnIntoLeafItem({
        format: 'numbered',
        icon: <ListOrdered />,
        isInstalled: (editor) => editor.plugin(BaseListPlugin).installed,
        keywords: ['turn numbered', 'turn ol', 'turn ordered'],
        target: 'Numbered list',
      }),
      turnIntoLeafItem({
        format: 'task',
        icon: <Square />,
        isInstalled: (editor) => editor.plugin(BaseListPlugin).installed,
        keywords: ['turn todo', 'turn checklist', 'turn task'],
        target: 'To-do list',
      }),
      {
        icon: <ChevronRightIcon className="[&:dir(rtl)]:rotate-180" />,
        isAvailable: (editor) =>
          editor.plugin(BaseDetailsPlugin).installed &&
          !editor.read.nodes.above({ type: BaseDetailsPlugin }),
        keywords: ['convert', 'turn toggle', 'turn collapsible'],
        label: `${TURN_INTO_PREFIX}Details`,
        onSelect: (_editor, tx) => tx.plugin(BaseDetailsPlugin).toggle(),
      },
      turnIntoToggleHeadingItem(1),
      turnIntoToggleHeadingItem(2),
      turnIntoToggleHeadingItem(3),
      turnIntoToggleHeadingItem(4),
      {
        icon: <Code2 />,
        isAvailable: (editor) =>
          editor.plugin(BaseCodeBlockPlugin).installed &&
          !editor.read.nodes.some({ type: BaseCodeBlockPlugin }),
        keywords: ['convert', 'turn code', 'turn codeblock'],
        label: `${TURN_INTO_PREFIX}Code Block`,
        onSelect: (_editor, tx) => {
          tx.plugin(BaseCodeBlockPlugin).toggle();
        },
      },
      {
        icon: <Quote />,
        isAvailable: (editor) =>
          editor.plugin(BaseBlockquotePlugin).installed &&
          !editor.read.nodes.above({ type: BaseBlockquotePlugin }),
        keywords: ['convert', 'turn quote', 'turn blockquote'],
        label: `${TURN_INTO_PREFIX}Blockquote`,
        onSelect: (editor, tx) => {
          const toggled = tx.plugin(BaseBlockquotePlugin).toggle();

          if (toggled && editor.plugin(BaseListPlugin).installed) {
            tx.plugin(BaseListPlugin).clear();
          }

          return toggled;
        },
      },
      {
        icon: <LightbulbIcon />,
        isAvailable: (editor) =>
          editor.plugin(BaseCalloutPlugin).installed &&
          !editor.read.nodes.above({ type: BaseCalloutPlugin }),
        keywords: ['convert', 'turn callout', 'turn note'],
        label: `${TURN_INTO_PREFIX}Callout`,
        onSelect: (_editor, tx) => tx.plugin(BaseCalloutPlugin).toggle(),
      },
      turnIntoColumnsItem(2),
      turnIntoColumnsItem(3),
    ],
  },
  {
    group: 'Actions',
    items: [
      {
        icon: <CopyIcon />,
        keywords: ['dup', 'clone', 'copy block'],
        label: 'Duplicate',
        onSelect: (_editor, tx) => {
          const entry = tx.nodes.block();

          if (!entry) return false;

          tx.blocks.duplicate({ at: entry[1], select: true });

          return true;
        },
      },
      {
        icon: <Trash2Icon />,
        keywords: ['del', 'remove', 'trash'],
        label: 'Delete',
        onSelect: (_editor, tx) => {
          const entry = tx.nodes.block();

          if (!entry) return false;

          tx.nodes.remove({ at: entry[1] });

          return true;
        },
      },
    ],
  },
];

export const isNotInCode = (editor: Editor) => {
  const codeBlock = editor.plugin(BaseCodeBlockPlugin);
  const code = editor.plugin(BaseCodePlugin);

  return (
    (!codeBlock.installed ||
      !editor.read.nodes.some({ type: BaseCodeBlockPlugin })) &&
    (!code.installed || !code.read.isActive())
  );
};

// Formatting marks only: collaboration marks such as `authored`, `comment` or
// `suggestion` must keep `/` working in Suggesting mode.
const FORMATTING_MARKS = [
  'backgroundColor',
  'bold',
  'code',
  'color',
  'fontFamily',
  'fontSize',
  'highlight',
  'italic',
  'kbd',
  'strikethrough',
  'sub',
  'subscript',
  'sup',
  'superscript',
  'underline',
] as const;

/**
 * Whether typing `/` should open the slash menu: not in code, and not while
 * the caret carries a formatting mark, where `/` is usually prose (`and/or`).
 */
export const canTriggerSlash = (editor: Editor) => {
  if (!isNotInCode(editor)) return false;

  const marks = editor.read.marks();

  return !marks || !FORMATTING_MARKS.some((key) => Boolean(marks[key]));
};

const mergeGroups = (appItems: readonly SlashItem[]): readonly Group[] => {
  if (appItems.length === 0) return groups;

  const appByLabel = new Map<string, SlashItem>();

  for (const item of appItems) {
    appByLabel.set(item.label, item);
  }

  const placed = new Set<string>();
  const groupNames = [
    ...new Set([
      ...groups.map(({ group }) => group),
      ...[...appByLabel.values()].map(({ group }) => group),
    ]),
  ];

  return groupNames.map((group) => {
    const builtIn = groups.find((each) => each.group === group)?.items ?? [];
    const items: Item[] = [];

    for (const item of builtIn) {
      const override = appByLabel.get(item.label);

      if (!override) {
        items.push(item);
      } else if (override.group === group) {
        const { group: _group, icon: Icon, ...rest } = override;
        items.push({ ...rest, icon: <Icon /> });
        placed.add(override.label);
      }
    }

    for (const item of appByLabel.values()) {
      if (item.group !== group || placed.has(item.label)) continue;

      const { group: _group, icon: Icon, ...rest } = item;
      items.push({ ...rest, icon: <Icon /> });
      placed.add(item.label);
    }

    return { group, items };
  });
};

const SLASH_RUN_REFUSED = new Error('slash-run-refused');

const computeRefusedSlashLabels = (
  allGroups: readonly Group[],
  editor: Editor
) => {
  const entry = editor.read.selection() ? editor.read.nodes.block() : undefined;
  const readOnly = editor.read.view.isReadOnly();

  return new Set(
    allGroups.flatMap(({ items }) =>
      items.flatMap(
        ({ block, canRun, isAvailable, label, onRun, onSelect }) => {
          if (!(isAvailable?.(editor) ?? true)) return [];
          if (readOnly && (onSelect || onRun || block)) return [label];
          if (onSelect && !editor.can((tx) => onSelect(editor, tx))) {
            return [label];
          }
          if (canRun && !editor.can((tx) => canRun(editor, tx))) {
            return [label];
          }

          const placeholder = block?.(editor);

          return placeholder &&
            (!entry ||
              !editor.can(
                (tx) =>
                  tx.blocks.insert(placeholder, { after: entry[1] }) !==
                  undefined
              ))
            ? [label]
            : [];
        }
      )
    )
  );
};

const getAvailableGroups = (
  allGroups: readonly Group[],
  editor: Editor,
  refused: ReadonlySet<string>,
  _uploadRules: unknown
) =>
  allGroups
    .map(({ group, items }) => ({
      group,
      items: items.filter(
        (item) =>
          !refused.has(item.label) && (item.isAvailable?.(editor) ?? true)
      ),
    }))
    .filter(({ items }) => items.length > 0);

/**
 * Resolves the available `SlashPlugin` groups for the current editor selection
 * (respecting `isNotInCode`, locks, Suggesting mode, read-only, and `editor.can`
 * dry-runs). Shared by `SlashCombobox` and `EditorCommandBar`.
 */
export function getAvailableSlashGroups(
  editor: Editor,
  appItems: readonly SlashItem[] = []
): readonly SlashMenuGroup[] {
  if (!isNotInCode(editor)) return [];

  const allGroups = mergeGroups(appItems);
  const refused = computeRefusedSlashLabels(allGroups, editor);

  return getAvailableGroups(allGroups, editor, refused, null);
}

type PendingSlashCommand = {
  anchor: Anchor<Range>;
  anchorRect: DOMRect;
  inlineArg: string;
  item: SlashMenuItem;
};

export function SlashCombobox({ editableRef }: EditableSiblingProps) {
  const editor = useEditor();
  const [pending, setPending] = React.useState<PendingSlashCommand | null>(
    null
  );

  const pendingRef = React.useRef<PendingSlashCommand | null>(null);

  React.useLayoutEffect(() => {
    pendingRef.current = pending;
  });

  React.useEffect(
    () => () => {
      pendingRef.current?.anchor.release();
    },
    []
  );

  const openParameterized = React.useCallback(
    (item: SlashMenuItem, matchRange: Range, inlineArg: string) => {
      const anchorRect =
        editor.api.dom.resolveRangeRect(matchRange) ??
        editableRef.current?.getBoundingClientRect() ??
        new DOMRect(0, 0, 0, 0);
      const anchor = editor.anchor(matchRange, { deletion: 'drop' });

      pendingRef.current?.anchor.release();
      setPending({ anchor, anchorRect, inlineArg, item });
    },
    [editableRef, editor]
  );

  const cancelPending = React.useCallback(() => {
    pendingRef.current?.anchor.release();
    setPending(null);
    editor.api.dom.focus();
  }, [editor]);

  return (
    <>
      <InlineCombobox
        editableRef={editableRef}
        maxQueryLength={200}
        trigger="/"
        triggerQuery={canTriggerSlash}
      >
        <SlashComboboxContent onOpenParameterized={openParameterized} />
        <SlashQueryHint editableRef={editableRef} />
      </InlineCombobox>

      {pending?.item.arguments ? (
        <CommandArgumentPopover
          anchorRect={pending.anchorRect}
          arguments={pending.item.arguments}
          description={pending.item.description}
          inlineArg={pending.inlineArg}
          open={true}
          title={pending.item.label}
          onCancel={cancelPending}
          onSubmit={(values) => {
            const current = pending;

            setPending(null);
            const range = current.anchor.resolve(editor);

            current.anchor.release();
            if (range && !editor.read.view.isReadOnly()) {
              try {
                editor.update({ history: 'new-batch' }, (tx) => {
                  tx.text.delete({ at: range });
                  tx.selection.set(RangeApi.start(range));

                  if (current.item.onRun?.(editor, tx, values) === false) {
                    throw SLASH_RUN_REFUSED;
                  }
                });
              } catch (error) {
                if (error !== SLASH_RUN_REFUSED) throw error;
              }
            }
            if (current.item.focusEditor !== false) {
              editor.api.dom.focus();
            }
          }}
        />
      ) : null}
    </>
  );
}

function SlashQueryHint({ editableRef }: EditableSiblingProps) {
  const editor = useEditor();
  const match = useInlineComboboxMatch();
  const query = useInlineComboboxQuery();
  const range = match?.range;
  const empty = query === '';
  const [hint, setHint] = React.useState<{
    body: HTMLElement;
    empty: boolean;
    style: React.CSSProperties;
  } | null>(null);

  React.useLayoutEffect(() => {
    const editable = editableRef.current;
    const view = editable?.ownerDocument.defaultView;

    if (!range || !editable || !view) {
      setHint(null);

      return undefined;
    }

    const measure = () => {
      const rect = editor.api.dom.resolveRangeRect(range);

      if (!rect) {
        setHint(null);

        return;
      }

      const { direction, fontFamily, fontSize } =
        view.getComputedStyle(editable);
      const rtl = direction === 'rtl';

      // One pill wraps `/` (4px each side) and, while the query is empty, the
      // hint text after a 2px gap.
      setHint({
        body: editable.ownerDocument.body,
        empty,
        style: {
          direction: rtl ? 'rtl' : 'ltr',
          fontFamily,
          fontSize,
          height: rect.height + 4,
          lineHeight: `${rect.height + 4}px`,
          top: rect.top - 2,
          ...(rtl
            ? { right: view.innerWidth - rect.right - 4 }
            : { left: rect.left - 4 }),
          ...(empty
            ? { paddingInlineEnd: 6, paddingInlineStart: rect.width + 6 }
            : { width: rect.width + 8 }),
        },
      });
    };

    measure();
    view.addEventListener('scroll', measure, true);
    view.addEventListener('resize', measure);

    return () => {
      view.removeEventListener('scroll', measure, true);
      view.removeEventListener('resize', measure);
    };
  }, [editableRef, editor, empty, range]);

  if (!hint) return null;

  return createPortal(
    <span
      aria-hidden="true"
      className="pointer-events-none fixed z-40 rounded-md bg-foreground/5 whitespace-nowrap text-muted-foreground/75 select-none dark:bg-foreground/7 print:hidden"
      data-slot="slash-query-hint"
      style={hint.style}
    >
      {hint.empty ? 'Type to search' : null}
    </span>,
    hint.body
  );
}

function SlashComboboxContent({
  onOpenParameterized,
}: {
  onOpenParameterized: (
    item: SlashMenuItem,
    matchRange: Range,
    inlineArg: string
  ) => void;
}) {
  const editor = useEditor();

  if (editor.plugin(BaseUploadPlugin).installed) {
    return (
      <UploadAwareSlashComboboxContent
        onOpenParameterized={onOpenParameterized}
      />
    );
  }

  return (
    <SlashComboboxContentView
      uploadRules={null}
      onOpenParameterized={onOpenParameterized}
    />
  );
}

function UploadAwareSlashComboboxContent({
  onOpenParameterized,
}: {
  onOpenParameterized: (
    item: SlashMenuItem,
    matchRange: Range,
    inlineArg: string
  ) => void;
}) {
  const uploadRules = usePluginStore(BaseUploadPlugin, 'rules');

  return (
    <SlashComboboxContentView
      uploadRules={uploadRules}
      onOpenParameterized={onOpenParameterized}
    />
  );
}

function SlashComboboxContentView({
  onOpenParameterized,
  uploadRules,
}: {
  onOpenParameterized: (
    item: SlashMenuItem,
    matchRange: Range,
    inlineArg: string
  ) => void;
  uploadRules: unknown;
}) {
  const editor = useEditor();
  const query = useInlineComboboxQuery();
  const match = useInlineComboboxMatch();
  const dismiss = useInlineComboboxDismiss();
  const appItems = usePluginStore(SlashPlugin, 'items');
  const allGroups = mergeGroups(appItems);
  // This content mounts when the menu opens, so each item's insert is dry-run
  // once per open rather than on every query keystroke. A lock, the schema,
  // read-only or Suggesting can refuse it.
  const [refused] = React.useState(() =>
    computeRefusedSlashLabels(allGroups, editor)
  );
  const availableGroups = getAvailableGroups(
    allGroups,
    editor,
    refused,
    uploadRules
  );
  const flatAvailable = availableGroups.flatMap(({ group, items }) =>
    items.map((item) => ({ ...item, group }))
  );
  const rankedAcrossGroups = rankOptions(flatAvailable, query);
  const paramMatch =
    rankedAcrossGroups.length === 0
      ? matchParameterizedCommand(query, flatAvailable)
      : null;
  const inlineArg = paramMatch?.inlineArg ?? '';
  const sections = query.trim()
    ? [
        {
          group: undefined,
          items: paramMatch ? [paramMatch.command] : rankedAcrossGroups,
        },
      ]
    : availableGroups;

  return (
    <InlineComboboxContent
      className="max-h-[min(36rem,var(--popover-available-height,36rem))] w-[324px] max-w-[calc(100vw-16px)] rounded-xl border border-border/80 shadow-[0_12px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-1px_rgba(0,0,0,0.06)] ring-0 dark:shadow-[0_12px_28px_-6px_rgba(0,0,0,0.45)]"
      sideOffset={6}
      footer={
        <div
          className="flex h-8 shrink-0 items-center justify-between border-t border-border/80 bg-popover px-3 text-xs text-muted-foreground"
          data-slot="slash-footer"
          role="presentation"
        >
          <button
            className="-ms-1 rounded-sm px-1 py-0.5 hover:bg-accent hover:text-accent-foreground"
            tabIndex={-1}
            type="button"
            onClick={() => dismiss()}
          >
            Close menu
          </button>
          <kbd className="font-sans text-muted-foreground/80">esc</kbd>
        </div>
      }
    >
      <InlineComboboxEmpty>No results</InlineComboboxEmpty>

      {sections.map(({ group, items }) => (
        <InlineComboboxGroup key={group ?? 'results'}>
          {group ? (
            <InlineComboboxGroupLabel>{group}</InlineComboboxGroupLabel>
          ) : null}

          {items.map((item) => {
            const {
              arguments: args,
              description,
              focusEditor,
              icon,
              label,
              onClick,
              onSelect,
              shortcut,
            } = item;
            const hasArgs = Boolean(args?.length);
            const isTurnInto = label.startsWith(TURN_INTO_PREFIX);
            const displayLabel = isTurnInto
              ? label.slice(TURN_INTO_PREFIX.length)
              : label;

            return (
              <InlineComboboxItem
                key={label}
                className={cn(
                  "group/slash-item gap-2.5 rounded-md px-1.5 [&_svg:not([class*='size-'])]:size-3.5",
                  description ? 'h-auto py-1.5' : 'h-[30px] min-h-0 py-0'
                )}
                complete={!hasArgs}
                focusEditor={hasArgs ? false : focusEditor}
                onClick={() => {
                  if (hasArgs) {
                    if (!match) return;
                    const { range } = match;

                    dismiss();
                    onOpenParameterized(item, range, inlineArg);
                  } else {
                    onClick?.(editor);
                  }
                }}
                onSelect={hasArgs ? undefined : (tx) => onSelect?.(editor, tx)}
              >
                <div
                  aria-hidden="true"
                  className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border/80 bg-background text-muted-foreground shadow-2xs group-data-[active-item=true]/slash-item:border-border group-data-[active-item=true]/slash-item:bg-background group-data-[active-item=true]/slash-item:text-foreground dark:bg-background/60 [&_svg]:stroke-[1.75]"
                  data-slot="slash-item-icon"
                >
                  {icon}
                </div>
                {description ? (
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate">
                        {isTurnInto ? (
                          <span className="sr-only">{TURN_INTO_PREFIX}</span>
                        ) : null}
                        {displayLabel}
                      </span>
                      {isTurnInto && !group ? (
                        <span
                          aria-hidden="true"
                          className="shrink-0 text-xs text-muted-foreground group-data-[active-item=true]/slash-item:text-accent-foreground/80"
                        >
                          · Turn into
                        </span>
                      ) : null}
                      {args && args.length > 0 ? (
                        <span className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-muted-foreground">
                          {args.map((arg) => arg.name).join(' · ')}
                        </span>
                      ) : null}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {description}
                    </div>
                  </div>
                ) : (
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate">
                      {isTurnInto ? (
                        <span className="sr-only">{TURN_INTO_PREFIX}</span>
                      ) : null}
                      {displayLabel}
                    </span>
                    {isTurnInto && !group ? (
                      <span
                        aria-hidden="true"
                        className="shrink-0 text-xs text-muted-foreground group-data-[active-item=true]/slash-item:text-accent-foreground/80"
                      >
                        · Turn into
                      </span>
                    ) : null}
                    {args && args.length > 0 ? (
                      <span className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-muted-foreground">
                        {args.map((arg) => arg.name).join(' · ')}
                      </span>
                    ) : null}
                  </div>
                )}
                {shortcut ? (
                  <span
                    aria-hidden="true"
                    className="ms-auto shrink-0 ps-3 font-mono text-xs text-muted-foreground group-data-[active-item=true]/slash-item:text-accent-foreground"
                  >
                    {shortcut}
                  </span>
                ) : null}
              </InlineComboboxItem>
            );
          })}
        </InlineComboboxGroup>
      ))}
    </InlineComboboxContent>
  );
}

export const SlashPlugin = definePlugin('slashCommand', {
  editOnly: true,
  initialState: (): { items: readonly SlashItem[] } => ({
    items: [],
  }),
  slots: { afterEditable: SlashCombobox },
});

export const SlashKit = [SlashPlugin];
