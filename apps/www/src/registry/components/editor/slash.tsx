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
  Code2,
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
  ImageUpIcon,
  LightbulbIcon,
  ListChecksIcon,
  ListIcon,
  ListOrdered,
  MinusIcon,
  PenLineIcon,
  PenToolIcon,
  Quote,
  RadicalIcon,
  Square,
  SuperscriptIcon,
  Table,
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
  CalloutPlugin,
  calloutToggle,
  calloutUpsert,
  CodeBlockPlugin,
  codeBlockToggle,
  codeBlockUpsert,
  codeIsActive,
  CodePlugin,
  ColumnGroupPlugin,
  columnGroupToggle,
  columnGroupUpsert,
  ColumnItemPlugin,
  dateInsert,
  DatePlugin,
  definePlugin,
  deleteRange,
  DetailsPlugin,
  DetailsSummaryPlugin,
  detailsToggle,
  detailsUpsert,
  detailsWrap,
  elementOf,
  type ElementNode,
  ends,
  EquationPlugin,
  equationUpsert,
  findAbove,
  FontBackgroundColorPlugin,
  fontBackgroundColorValue,
  FontColorPlugin,
  fontColorValue,
  footnoteInsert,
  FootnotePlugin,
  getPluginStore,
  getPluginViewStore,
  hasPlugin,
  HeadingPlugin,
  headingSetLevel,
  headingUpsert,
  HorizontalRulePlugin,
  horizontalRuleUpsert,
  inlineEquationInsert,
  InlineEquationPlugin,
  insertBlocks,
  InsertText,
  insertText,
  isCollapsed,
  isElementNode,
  isTextNode,
  listClear,
  ListPlugin,
  listUpsert,
  marksAt,
  override,
  ParagraphPlugin,
  paragraphUpsert,
  pluginElementType,
  pluginStoreFacet,
  point,
  provide,
  rangeOf,
  removeNode,
  replace,
  select,
  selectionOf,
  setMark,
  setProps,
  span,
  type Span,
  textOf,
  TocPlugin,
  tocUpsert,
  type Transaction,
  widthOf,
} from 'platejs';
import { aiOpen, AIPlugin } from 'platejs/ai/react';
import {
  focusEditor as plateFocusEditor,
  getEditableElement,
  mountedOf,
  resolveRangeRect,
} from 'platejs/dom';
import {
  FieldPlugin,
  type FieldKind,
  fieldInsert,
  fieldList,
} from 'platejs/field';
import { BoardPlugin, boardInsert } from 'platejs/labs/board';
import {
  AudioPlugin,
  FilePlugin,
  ImagePlugin,
  MediaEmbedPlugin,
  VideoPlugin,
  imageInsert,
  imageNormalizeUrl,
} from 'platejs/media';
import {
  slotView,
  type Editor,
  type SlotProps,
  useEditor,
  usePluginStore,
  useViewStore,
} from 'platejs/react';
import { TablePlugin, tableUpsert } from 'platejs/table';
import {
  type UploadKind,
  UploadPlugin,
  type UploadPluginState,
  uploadUpsert,
} from 'platejs/upload';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { recordRecentEditorColor } from '@/registry/lib/editor-colors';
import { observeResize } from '@/registry/lib/resize-observer';
import {
  applyLeafFormat,
  isLeafFormatActive,
  type LeafFormat,
} from '@/registry/lib/turn-into-block';

import { BaseAiBlockPlugin, insertAiBlock } from './ai-block-plugin';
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
  MediaUrlPlugin,
  type MediaUrlTarget,
  openMediaUrlDialog,
} from './media-url-dialog';

const WEB_BOOKMARK_TYPE = 'web_bookmark';
const BREADCRUMB_BLOCK_TYPE = 'breadcrumb';
const INLINE_TAB_GROUP_TYPE = 'inline_tab_group';
const INLINE_TAB_ITEM_TYPE = 'inline_tab_item';

type CanTransaction = Transaction;

export type SlashMenuItem = {
  arguments?: readonly CommandArgument[];
  /**
   * The block an `onClick` insert places later, such as media a URL dialog
   * asks for. The menu dry-runs it to disable the item.
   */
  block?: (editor: Editor) => ElementNode | undefined;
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

type BuiltInSchemaProbe =
  | { kind: 'delete' }
  | { kind: 'duplicate' }
  | { kind: 'inline'; type: (editor: Editor) => string }
  | { kind: 'insert'; summarySafe?: boolean; type: (editor: Editor) => string }
  | { kind: 'mark'; key: 'backgroundColor' | 'color'; value?: string }
  | {
      kind: 'turn-into';
      summarySafe?: boolean;
      type: (editor: Editor) => string;
    }
  | { kind: 'turn-into-list' };

const BUILT_IN_SCHEMA_PROBES = new WeakMap<SlashMenuItem, BuiltInSchemaProbe>();

const withProbe = (item: Item, probe: BuiltInSchemaProbe): Item => {
  BUILT_IN_SCHEMA_PROBES.set(item, probe);

  return item;
};

const isAboveType = (editor: Editor, type: string): boolean => {
  const range = rangeOf(selectionOf(editor));
  if (!range) return false;
  return Boolean(findAbove(editor, (node) => node.type === type, range.anchor));
};

const insertOrReplaceBlock = (
  tx: Transaction,
  node: ElementNode,
  options?: { replaceEmpty?: boolean; select?: boolean }
): boolean => {
  const block = blockOf(tx);
  if (!block) {
    const end = tx.state.doc.size();
    insertBlocks(tx, [node], point(end));
    if (options?.select) select(tx, point(end + 1));
    return true;
  }
  const isEmpty =
    textOf(tx, block.key).length === 0 &&
    block.node.children.every((c) => isTextNode(c));
  if (options?.replaceEmpty && isEmpty) {
    replace(
      tx,
      block.at,
      block.at + widthOf(tx.state, block.node),
      block.root,
      [node]
    );
    if (options?.select) select(tx, point(block.at + 1, block.root));
    return true;
  }
  const insertPos = block.at + widthOf(tx.state, block.node);
  insertBlocks(tx, [node], block.key, 'after');
  if (options?.select) select(tx, point(insertPos + 1, block.root));
  return true;
};

const columnsItem = (columns: 2 | 3): Item =>
  withProbe(
    {
      icon: columns === 2 ? <Columns2Icon /> : <Columns3Icon />,
      // Column groups do not nest, so the insert is a no-op inside a column.
      isAvailable: (editor) =>
        hasPlugin(editor, ColumnGroupPlugin) &&
        !isAboveType(editor, pluginElementType(editor, ColumnItemPlugin)),
      keywords: ['col', 'layout'],
      label: `${columns} columns`,
      onSelect: (_editor, tx) =>
        columnGroupUpsert(tx, { columns }, { select: true }),
    },
    {
      kind: 'insert',
      type: (editor) => pluginElementType(editor, ColumnGroupPlugin),
    }
  );

const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;
const ACCEPTED_RASTER_IMAGE_TYPES = new Set([
  'image/avif',
  'image/bmp',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const ACCEPTED_RASTER_IMAGE_ACCEPT =
  'image/avif,image/bmp,image/gif,image/jpeg,image/png,image/webp';
const RASTER_DATA_URL_RE =
  /^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[a-z\d+/]*={0,2}$/iu;

const BUILT_IN_IMAGE_FALLBACK_ITEMS = new WeakSet<SlashMenuItem>();

const acceptsUpload = (editor: Editor, kind: UploadKind) => {
  if (!hasPlugin(editor, UploadPlugin)) return false;
  const state = getPluginStore(editor, UploadPlugin).get() as UploadPluginState;
  return state.upload !== null && state.accept?.(kind) !== null;
};

const resolveImageFallbackUrl = (
  editor: Editor,
  rawUrl: string
): Readonly<{ kind: 'data' | 'normalized'; url: string }> | null => {
  const trimmed = rawUrl.trim();

  if (!hasPlugin(editor, ImagePlugin) || !trimmed) return null;

  const normalized = imageNormalizeUrl(editor, trimmed);

  if (normalized) {
    return { kind: 'normalized', url: normalized.url };
  }

  const imageState = getPluginStore(editor, ImagePlugin).get() as {
    isUrl?: ((url: string) => boolean) | null;
    transformUrl?: ((url: string) => string) | null;
  };
  const customIsUrl = imageState.isUrl ?? null;
  const transformUrl = imageState.transformUrl ?? null;
  const candidate = transformUrl ? transformUrl(trimmed) : trimmed;

  if (
    RASTER_DATA_URL_RE.test(candidate) &&
    (customIsUrl === null || customIsUrl(candidate))
  ) {
    return { kind: 'data', url: candidate };
  }

  return null;
};

const readLocalRasterImage = (
  file: File
): Promise<
  | Readonly<{ dataUrl: string; ok: true }>
  | Readonly<{ error: string; ok: false }>
> => {
  if (!ACCEPTED_RASTER_IMAGE_TYPES.has(file.type.toLowerCase())) {
    return Promise.resolve({
      error:
        'Unsupported image type. Choose a PNG, JPEG, GIF, WebP, AVIF, or BMP image.',
      ok: false,
    });
  }

  if (file.size > MAX_INLINE_IMAGE_BYTES) {
    return Promise.resolve({
      error: 'Image is too large (max 4 MB without an upload handler).',
      ok: false,
    });
  }

  return new Promise((resolve) => {
    const reader = new FileReader();

    reader.addEventListener('error', () => {
      resolve({ error: 'Could not read image file.', ok: false });
    });
    reader.addEventListener('load', () => {
      const result = typeof reader.result === 'string' ? reader.result : '';

      if (!RASTER_DATA_URL_RE.test(result)) {
        resolve({
          error:
            'Unsupported image encoding. Choose a PNG, JPEG, GIF, WebP, AVIF, or BMP image.',
          ok: false,
        });

        return;
      }

      resolve({ dataUrl: result, ok: true });
    });
    reader.readAsDataURL(file);
  });
};

const mediaUrlBlock = (
  editor: Editor,
  plugin: MediaUrlTarget
): ElementNode => ({
  children: [{ text: '' }],
  type: pluginElementType(editor, plugin),
  url: 'https://platejs.org/',
});

// The completion has already removed the query, so the media replaces the
// paragraph it leaves empty.
const openMediaUrl = (editor: Editor, plugin: MediaUrlTarget) => {
  if (!hasPlugin(editor, MediaUrlPlugin) || editor.readOnly) return;

  openMediaUrlDialog(editor, plugin, { replaceEmpty: true, select: true });
};

const builtInImageItem = (): Item => {
  const item: Item = {
    block: (editor) =>
      acceptsUpload(editor, 'image')
        ? undefined
        : mediaUrlBlock(editor, ImagePlugin),
    focusEditor: false,
    icon: <ImageIcon />,
    isAvailable: (editor) =>
      hasPlugin(editor, ImagePlugin) &&
      (acceptsUpload(editor, 'image') ||
        hasPlugin(editor, SlashPlugin) ||
        hasPlugin(editor, MediaUrlPlugin)),
    keywords: ['img', 'picture', 'photo'],
    label: 'Image',
    onClick: (editor) => {
      if (!acceptsUpload(editor, 'image')) {
        if (hasPlugin(editor, SlashPlugin)) {
          openSlashImageFallback(editor, { replaceEmpty: true });
        } else {
          openMediaUrl(editor, ImagePlugin);
        }
      } else if (!editor.readOnly) {
        plateFocusEditor(editor);
      }
    },
    onSelect: (editor, tx) =>
      acceptsUpload(editor, 'image')
        ? uploadUpsert(tx, { kind: 'image' }, { select: true })
        : undefined,
  };

  BUILT_IN_IMAGE_FALLBACK_ITEMS.add(item);

  return withProbe(item, {
    kind: 'insert',
    type: (editor) => pluginElementType(editor, UploadPlugin),
  });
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
  plugin: typeof AudioPlugin;
}): Item =>
  withProbe(
    {
      block: (editor) =>
        acceptsUpload(editor, kind) ? undefined : mediaUrlBlock(editor, plugin),
      focusEditor: false,
      icon,
      isAvailable: (editor) =>
        hasPlugin(editor, plugin) &&
        (acceptsUpload(editor, kind) || hasPlugin(editor, MediaUrlPlugin)),
      keywords,
      label,
      onClick: (editor) => {
        if (!acceptsUpload(editor, kind)) {
          openMediaUrl(editor, plugin);
        } else if (!editor.readOnly) {
          plateFocusEditor(editor);
        }
      },
      onSelect: (editor, tx) =>
        acceptsUpload(editor, kind)
          ? uploadUpsert(tx, { kind }, { select: true })
          : undefined,
    },
    {
      kind: 'insert',
      type: (editor) => pluginElementType(editor, UploadPlugin),
    }
  );

export type SlashMenuGroup = {
  group: string;
  items: readonly SlashMenuItem[];
};

type Group = SlashMenuGroup;

/**
 * A slash menu item an app adds through `SlashPlugin`'s `items` state. It joins
 * the group with the same name, starts a new group at the top of the menu, or
 * replaces a built-in item that shares its `label`.
 */
export type SlashItem = Omit<Item, 'icon'> & {
  group: string;
  icon: () => React.ReactNode;
};

const isTitle = (editor: Editor, tx: Transaction) =>
  hasPlugin(editor, DetailsSummaryPlugin) &&
  blockOf(tx)?.node.type === pluginElementType(editor, DetailsSummaryPlugin);

type SlashHeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

const hasHeadingLevel = (editor: Editor, level: SlashHeadingLevel) => {
  if (!hasPlugin(editor, HeadingPlugin)) return false;
  const { levels } = getPluginStore(editor, HeadingPlugin).get() as {
    levels?: readonly number[];
  };
  return Array.isArray(levels) ? levels.includes(level) : true;
};

const upsertHeading = (
  editor: Editor,
  tx: Transaction,
  level: SlashHeadingLevel
) =>
  isTitle(editor, tx)
    ? headingSetLevel(tx, level)
    : headingUpsert(tx, { level }, { select: true });

const hasToggleHeading = (editor: Editor, level: SlashHeadingLevel) =>
  hasPlugin(editor, DetailsPlugin) &&
  hasPlugin(editor, DetailsSummaryPlugin) &&
  hasHeadingLevel(editor, level);

const summaryLevelAtSelection = (editor: Editor) => {
  const block = selectionOf(editor) ? blockOf(editor) : null;

  return hasPlugin(editor, DetailsSummaryPlugin) &&
    block?.node.type === pluginElementType(editor, DetailsSummaryPlugin)
    ? ((block.node.level as number | undefined) ?? 0)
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
  tx: Transaction,
  level: SlashHeadingLevel,
  mode: 'insert' | 'turn-into'
): boolean => {
  const summaryType = pluginElementType(editor, DetailsSummaryPlugin);
  const block = blockOf(tx);

  if (block?.node.type === summaryType) {
    if (block.node.level === level) {
      tx.refuse('same-toggle-level');
    }

    setProps(tx, block.key, { level });

    return true;
  }

  const applied =
    mode === 'insert'
      ? detailsUpsert(tx, {}, { select: true })
      : detailsWrap(tx);

  if (!applied) return false;

  const detailsType = pluginElementType(editor, DetailsPlugin);
  const range = rangeOf(tx.state.selection);
  const detailsBlock = range
    ? findAbove(tx, (node) => node.type === detailsType, range.anchor)
    : null;

  if (!detailsBlock) return false;

  const summaryEntry = tx.state.doc
    .resolve(point(detailsBlock.at + 2, detailsBlock.root))
    .find((e) => elementOf(tx, e.key)?.node.type === summaryType);

  if (!summaryEntry) return false;

  setProps(tx, summaryEntry.key, { level });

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
): Item =>
  withProbe(
    {
      icon: HEADING_ICONS[level],
      isAvailable: (editor) => hasHeadingLevel(editor, level),
      keywords: [
        ...keywords,
        `h${level}`,
        `heading${level}`,
        '#'.repeat(level),
      ],
      label: `Heading ${level}`,
      shortcut: '#'.repeat(level),
      onSelect: (editor, tx) => upsertHeading(editor, tx, level),
    },
    {
      kind: 'insert',
      summarySafe: true,
      type: (editor) => pluginElementType(editor, HeadingPlugin),
    }
  );

const ToggleHeadingIcon = ({ level }: { level: SlashHeadingLevel }) => (
  <span className="flex items-center text-xs leading-none font-semibold">
    <ChevronRightIcon className="size-2.5! [&:dir(rtl)]:rotate-180" />
    {level}
  </span>
);

const toggleHeadingItem = (level: SlashHeadingLevel): Item =>
  withProbe(
    {
      icon: <ToggleHeadingIcon level={level} />,
      isAvailable: (editor) => hasToggleHeading(editor, level),
      keywords: ['toggle', 'collapsible', `toggle h${level}`, `th${level}`],
      label: `Toggle heading ${level}`,
      onSelect: (editor, tx) => applyToggleHeading(editor, tx, level, 'insert'),
    },
    {
      kind: 'insert',
      type: (editor) => pluginElementType(editor, DetailsPlugin),
    }
  );

const TURN_INTO_PREFIX = 'Turn into ';

const turnIntoToggleHeadingItem = (level: SlashHeadingLevel): Item =>
  withProbe(
    {
      icon: <ToggleHeadingIcon level={level} />,
      isAvailable: (editor) =>
        hasToggleHeading(editor, level) &&
        summaryLevelAtSelection(editor) !== level,
      keywords: [
        'convert',
        `turn toggle h${level}`,
        `turnh${level}`,
        `turnth${level}`,
        'turn toggle heading',
      ],
      label: `${TURN_INTO_PREFIX}Toggle heading ${level}`,
      onSelect: (editor, tx) =>
        applyToggleHeading(editor, tx, level, 'turn-into'),
    },
    {
      kind: 'turn-into',
      summarySafe: true,
      type: (editor) => pluginElementType(editor, DetailsPlugin),
    }
  );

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
}): Item =>
  withProbe(
    {
      icon,
      isAvailable: (editor) =>
        isInstalled(editor) &&
        !(
          isLeafFormatActive(editor, format) &&
          (format !== 'text' ||
            !hasPlugin(editor, CodeBlockPlugin) ||
            !isAboveType(editor, pluginElementType(editor, CodeBlockPlugin)))
        ),
      keywords: ['convert', ...keywords],
      label: `${TURN_INTO_PREFIX}${target}`,
      onSelect: (editor, tx) =>
        applyLeafFormat(tx, format, hasPlugin(editor, ListPlugin)),
    },
    format === 'text'
      ? {
          kind: 'turn-into',
          summarySafe: true,
          type: (editor) => pluginElementType(editor, ParagraphPlugin),
        }
      : format.startsWith('heading-')
        ? {
            kind: 'turn-into',
            summarySafe: true,
            type: (editor) => pluginElementType(editor, HeadingPlugin),
          }
        : { kind: 'turn-into-list' }
  );

const turnIntoColumnsItem = (columns: 2 | 3): Item =>
  withProbe(
    {
      icon: columns === 2 ? <Columns2Icon /> : <Columns3Icon />,
      isAvailable: (editor) =>
        hasPlugin(editor, ColumnGroupPlugin) &&
        !isAboveType(editor, pluginElementType(editor, ColumnItemPlugin)),
      keywords: [
        'convert',
        `turn ${columns} col`,
        `turn ${columns} columns`,
        `turn${columns}col`,
        `turn${columns}columns`,
        'turncol',
      ],
      label: `${TURN_INTO_PREFIX}${columns} columns`,
      onSelect: (_editor, tx) => columnGroupToggle(tx, { columns }),
    },
    {
      kind: 'turn-into',
      type: (editor) => pluginElementType(editor, ColumnGroupPlugin),
    }
  );

const isFieldInsertAvailable = (editor: Editor) =>
  hasPlugin(editor, FieldPlugin) &&
  getPluginStore(editor, FieldPlugin).get('fillRole') == null;

const fieldSlashItem = ({
  defaultLabel,
  icon,
  keywords,
  kind,
  label,
}: {
  defaultLabel: string;
  icon: React.ReactNode;
  keywords: readonly string[];
  kind: FieldKind;
  label: string;
}): Item =>
  withProbe(
    {
      icon,
      isAvailable: isFieldInsertAvailable,
      keywords: ['field', 'form', ...keywords],
      label,
      onSelect: (editor, tx) => {
        const role = fieldList(editor)[0]?.node.role ?? 'signer';

        fieldInsert(tx, { kind, label: defaultLabel, role }, { select: true });
      },
    },
    {
      kind: 'inline',
      type: (editor) => pluginElementType(editor, FieldPlugin),
    }
  );

const SLASH_TEXT_COLORS = [
  { name: 'Gray', value: '#787774' },
  { name: 'Brown', value: '#9f6b53' },
  { name: 'Orange', value: '#d9730d' },
  { name: 'Yellow', value: '#cb912f' },
  { name: 'Green', value: '#448361' },
  { name: 'Blue', value: '#337ea9' },
  { name: 'Purple', value: '#9065b0' },
  { name: 'Pink', value: '#c14c8a' },
  { name: 'Red', value: '#d44c47' },
] as const;

const SLASH_BACKGROUND_COLORS = [
  { name: 'Gray', value: 'rgba(140, 140, 140, 0.2)' },
  { name: 'Brown', value: 'rgba(159, 107, 83, 0.2)' },
  { name: 'Orange', value: 'rgba(217, 115, 13, 0.2)' },
  { name: 'Yellow', value: 'rgba(223, 171, 1, 0.2)' },
  { name: 'Green', value: 'rgba(68, 131, 97, 0.2)' },
  { name: 'Blue', value: 'rgba(51, 126, 169, 0.2)' },
  { name: 'Purple', value: 'rgba(144, 101, 176, 0.2)' },
  { name: 'Pink', value: 'rgba(193, 76, 138, 0.2)' },
  { name: 'Red', value: 'rgba(212, 76, 71, 0.2)' },
] as const;

const applyBlockMarkColor = (
  tx: Transaction,
  key: 'backgroundColor' | 'color',
  value?: string
) => {
  const block = blockOf(tx);

  if (!block) return false;

  const hasText = textOf(tx, block.key).length > 0;

  if (hasText) {
    const start = block.at + 1;
    const end = block.at + widthOf(tx.state, block.node) - 1;
    setMark(tx, key, value ?? null, {
      anchor: point(start, block.root),
      focus: point(end, block.root),
    });
  } else {
    setMark(tx, key, value ?? null);
  }

  return true;
};

const slashColorItems = (): Item[] => [
  withProbe(
    {
      icon: (
        <span className="text-xs leading-none font-semibold text-foreground">
          A
        </span>
      ),
      isAvailable: (editor) => hasPlugin(editor, FontColorPlugin),
      keywords: ['color', 'default', 'reset', 'clear color', 'text color'],
      label: 'Default text',
      onSelect: (_editor, tx) => applyBlockMarkColor(tx, 'color'),
    },
    { kind: 'mark', key: 'color' }
  ),
  ...SLASH_TEXT_COLORS.map(({ name, value }) =>
    withProbe(
      {
        icon: (
          <span
            className="text-xs leading-none font-semibold"
            style={{ color: value }}
          >
            A
          </span>
        ),
        isAvailable: (editor) => hasPlugin(editor, FontColorPlugin),
        keywords: ['color', 'text color', name.toLowerCase()],
        label: `${name} text`,
        onSelect: (_editor, tx) => applyBlockMarkColor(tx, 'color', value),
      },
      { kind: 'mark', key: 'color', value }
    )
  ),
  withProbe(
    {
      icon: (
        <span className="size-3.5 rounded-[3px] border border-border/80 bg-background" />
      ),
      isAvailable: (editor) => hasPlugin(editor, FontBackgroundColorPlugin),
      keywords: [
        'background',
        'highlight',
        'default',
        'reset',
        'clear background',
        'bg',
      ],
      label: 'Default background',
      onSelect: (_editor, tx) => applyBlockMarkColor(tx, 'backgroundColor'),
    },
    { kind: 'mark', key: 'backgroundColor' }
  ),
  ...SLASH_BACKGROUND_COLORS.map(({ name, value }) =>
    withProbe(
      {
        icon: (
          <span
            className="size-3.5 rounded-[3px] border border-foreground/15"
            style={{ backgroundColor: value }}
          />
        ),
        isAvailable: (editor) => hasPlugin(editor, FontBackgroundColorPlugin),
        keywords: [
          'background',
          'highlight',
          'bg',
          'color',
          name.toLowerCase(),
        ],
        label: `${name} background`,
        onSelect: (_editor, tx) =>
          applyBlockMarkColor(tx, 'backgroundColor', value),
      },
      { kind: 'mark', key: 'backgroundColor', value }
    )
  ),
];

/**
 * Adds a color item to the recently used colors. The caret must carry the
 * color, so a refused or vetoed command records nothing.
 */
export const recordSlashColor = (
  editor: Editor,
  modelEditor: Editor,
  item: SlashMenuItem
) => {
  const probe = BUILT_IN_SCHEMA_PROBES.get(item);

  if (probe?.kind !== 'mark' || !probe.value) return;

  const isText = probe.key === 'color';
  if (
    !hasPlugin(editor, isText ? FontColorPlugin : FontBackgroundColorPlugin) ||
    (isText ? fontColorValue(editor) : fontBackgroundColorValue(editor)) !==
      probe.value
  ) {
    return;
  }

  recordRecentEditorColor(modelEditor, {
    kind: isText ? 'text' : 'background',
    label: item.label,
    value: probe.value,
  });
};

const groups: Group[] = [
  // Each label lives in exactly one group, so search never lists it twice.
  {
    group: 'Suggested',
    items: [
      {
        focusEditor: false,
        icon: <PlateAiIcon still />,
        isAvailable: (editor) => hasPlugin(editor, AIPlugin),
        keywords: ['ask', 'assistant'],
        label: 'AI',
        onClick: (editor) => {
          if (!hasPlugin(editor, AIPlugin) || editor.readOnly) return;

          aiOpen(editor);
        },
      },
      withProbe(
        {
          icon: <Table />,
          isAvailable: (editor) => hasPlugin(editor, TablePlugin),
          keywords: ['grid'],
          label: 'Table',
          onSelect: (_editor, tx) =>
            tableUpsert(tx, { header: true }, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => pluginElementType(editor, TablePlugin),
        }
      ),
      withProbe(
        {
          icon: <LightbulbIcon />,
          isAvailable: (editor) => hasPlugin(editor, CalloutPlugin),
          keywords: ['note', 'info', 'alert', 'tip'],
          label: 'Callout',
          onSelect: (_editor, tx) => calloutUpsert(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => pluginElementType(editor, CalloutPlugin),
        }
      ),
    ],
  },
  {
    group: 'Basic blocks',
    items: [
      withProbe(
        {
          icon: <TypeIcon />,
          isAvailable: (editor) => hasPlugin(editor, ParagraphPlugin),
          keywords: ['paragraph'],
          label: 'Text',
          onSelect: (editor, tx) => {
            if (isTitle(editor, tx)) {
              const blk = blockOf(tx);
              if (blk) setProps(tx, blk.key, { level: null });
              return true;
            }
            return paragraphUpsert(tx, {}, { select: true });
          },
        },
        {
          kind: 'insert',
          summarySafe: true,
          type: (editor) => pluginElementType(editor, ParagraphPlugin),
        }
      ),
      headingItem(1, ['title']),
      headingItem(2, ['subtitle']),
      headingItem(3, ['subtitle']),
      withProbe(
        {
          icon: <ListIcon className="[&:dir(rtl)]:-scale-x-100" />,
          isAvailable: (editor) => hasPlugin(editor, ListPlugin),
          keywords: ['unordered', 'ul', '-'],
          label: 'Bulleted list',
          shortcut: '-',
          onSelect: (_editor, tx) =>
            listUpsert(tx, { type: 'bulleted' }, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) =>
            hasPlugin(editor, ParagraphPlugin)
              ? pluginElementType(editor, ParagraphPlugin)
              : 'paragraph',
        }
      ),
      withProbe(
        {
          icon: <ListOrdered />,
          isAvailable: (editor) => hasPlugin(editor, ListPlugin),
          keywords: ['ordered', 'ol', '1'],
          label: 'Numbered list',
          shortcut: '1.',
          onSelect: (_editor, tx) =>
            listUpsert(tx, { type: 'numbered' }, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) =>
            hasPlugin(editor, ParagraphPlugin)
              ? pluginElementType(editor, ParagraphPlugin)
              : 'paragraph',
        }
      ),
      withProbe(
        {
          icon: <Square />,
          isAvailable: (editor) => hasPlugin(editor, ListPlugin),
          keywords: ['checklist', 'task', 'checkbox', 'todo', '[]'],
          label: 'To-do list',
          shortcut: '[]',
          onSelect: (_editor, tx) =>
            listUpsert(tx, { type: 'task' }, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) =>
            hasPlugin(editor, ParagraphPlugin)
              ? pluginElementType(editor, ParagraphPlugin)
              : 'paragraph',
        }
      ),
      withProbe(
        {
          icon: <ChevronRightIcon className="[&:dir(rtl)]:rotate-180" />,
          isAvailable: (editor) => hasPlugin(editor, DetailsPlugin),
          keywords: ['toggle', 'collapsible', 'expandable', 'accordion'],
          label: 'Details',
          onSelect: (_editor, tx) => detailsUpsert(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => pluginElementType(editor, DetailsPlugin),
        }
      ),
      withProbe(
        {
          icon: <Code2 />,
          isAvailable: (editor) => hasPlugin(editor, CodeBlockPlugin),
          keywords: ['codeblock', '```'],
          label: 'Code block',
          shortcut: '```',
          onSelect: (_editor, tx) => codeBlockUpsert(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => pluginElementType(editor, CodeBlockPlugin),
        }
      ),
      withProbe(
        {
          icon: <Quote />,
          isAvailable: (editor) => hasPlugin(editor, BlockquotePlugin),
          keywords: ['citation', 'blockquote', 'quote', '>'],
          label: 'Blockquote',
          shortcut: '>',
          onSelect: (_editor, tx) => blockquoteUpsert(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => pluginElementType(editor, BlockquotePlugin),
        }
      ),
      withProbe(
        {
          icon: <MinusIcon />,
          isAvailable: (editor) => hasPlugin(editor, HorizontalRulePlugin),
          keywords: ['hr', 'horizontal rule', 'line', 'separator', '---'],
          label: 'Divider',
          shortcut: '---',
          onSelect: (_editor, tx) =>
            horizontalRuleUpsert(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => pluginElementType(editor, HorizontalRulePlugin),
        }
      ),
    ],
  },
  {
    group: 'More headings',
    items: [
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
      builtInImageItem(),
      mediaItem({
        icon: <FilmIcon />,
        keywords: ['movie'],
        kind: 'video',
        label: 'Video',
        plugin: VideoPlugin,
      }),
      mediaItem({
        icon: <AudioLinesIcon />,
        keywords: ['sound'],
        kind: 'audio',
        label: 'Audio',
        plugin: AudioPlugin,
      }),
      mediaItem({
        icon: <FileUpIcon />,
        keywords: ['document', 'attachment'],
        kind: 'file',
        label: 'File',
        plugin: FilePlugin,
      }),
      {
        block: (editor) => mediaUrlBlock(editor, MediaEmbedPlugin),
        focusEditor: false,
        icon: <FrameIcon />,
        isAvailable: (editor) =>
          hasPlugin(editor, MediaEmbedPlugin) &&
          hasPlugin(editor, MediaUrlPlugin),
        keywords: ['iframe', 'youtube', 'vimeo', 'tweet', 'link'],
        label: 'Embed',
        onClick: (editor) => {
          openMediaUrl(editor, MediaEmbedPlugin);
        },
      },
      withProbe(
        {
          focusEditor: false,
          icon: <BookmarkIcon />,
          isAvailable: (editor) =>
            Boolean(editor.state.schema.nodes[WEB_BOOKMARK_TYPE]),
          keywords: ['bookmark', 'web', 'link', 'card', 'preview', 'url'],
          label: 'Web bookmark',
          onSelect: (_editor, tx) =>
            insertOrReplaceBlock(
              tx,
              { children: [{ text: '' }], type: WEB_BOOKMARK_TYPE },
              { replaceEmpty: true, select: true }
            ),
        },
        {
          kind: 'insert',
          type: () => WEB_BOOKMARK_TYPE,
        }
      ),
    ],
  },
  {
    group: 'Advanced blocks',
    items: [
      withProbe(
        {
          icon: <TableOfContentsIcon />,
          isAvailable: (editor) => hasPlugin(editor, TocPlugin),
          keywords: ['toc'],
          label: 'Table of contents',
          onSelect: (_editor, tx) => tocUpsert(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => pluginElementType(editor, TocPlugin),
        }
      ),
      withProbe(
        {
          icon: <ChevronsRightIcon />,
          isAvailable: (editor) =>
            Boolean(editor.state.schema.nodes[BREADCRUMB_BLOCK_TYPE]),
          keywords: [
            'breadcrumb',
            'path',
            'navigation',
            'location',
            'ancestors',
          ],
          label: 'Breadcrumb',
          // A page keeps one breadcrumb; choosing it again just closes the menu.
          onSelect: (_editor, tx) => {
            for (const entry of tx.state.doc.nodes(
              span(0, tx.state.doc.size())
            )) {
              const node = entry[2];
              if (isElementNode(node) && node.type === BREADCRUMB_BLOCK_TYPE) {
                return;
              }
            }
            insertOrReplaceBlock(
              tx,
              { children: [{ text: '' }], type: BREADCRUMB_BLOCK_TYPE },
              { replaceEmpty: true, select: true }
            );
          },
        },
        {
          kind: 'insert',
          type: () => BREADCRUMB_BLOCK_TYPE,
        }
      ),
      columnsItem(2),
      columnsItem(3),
      withProbe(
        {
          icon: <Columns2Icon />,
          // Tab groups never nest, even through a details or a callout.
          isAvailable: (editor) =>
            Boolean(editor.state.schema.nodes[INLINE_TAB_GROUP_TYPE]) &&
            !isAboveType(editor, INLINE_TAB_ITEM_TYPE),
          keywords: ['tabs', 'tabbed', 'segmented'],
          label: 'Inline tabs',
          onSelect: (editor, tx) => {
            const range = rangeOf(tx.state.selection);
            if (
              range &&
              findAbove(
                tx,
                (node) => node.type === INLINE_TAB_ITEM_TYPE,
                range.anchor
              )
            ) {
              return false;
            }

            const paragraphType = pluginElementType(editor, ParagraphPlugin);

            return insertOrReplaceBlock(
              tx,
              {
                children: [
                  {
                    children: [
                      { children: [{ text: '' }], type: paragraphType },
                    ],
                    title: 'Tab 1',
                    type: INLINE_TAB_ITEM_TYPE,
                  },
                  {
                    children: [
                      { children: [{ text: '' }], type: paragraphType },
                    ],
                    title: 'Tab 2',
                    type: INLINE_TAB_ITEM_TYPE,
                  },
                ],
                type: INLINE_TAB_GROUP_TYPE,
              },
              { replaceEmpty: true, select: true }
            );
          },
        },
        {
          kind: 'insert',
          type: () => INLINE_TAB_GROUP_TYPE,
        }
      ),
      withProbe(
        {
          // The new block's prompt field takes focus.
          focusEditor: false,
          icon: <PlateAiIcon still />,
          isAvailable: (editor) =>
            hasPlugin(editor, BaseAiBlockPlugin) &&
            !isAboveType(editor, pluginElementType(editor, BaseAiBlockPlugin)),
          keywords: ['ai', 'ai block', 'prompt', 'refresh', 'summary'],
          label: 'AI block',
          onSelect: (_editor, tx) => insertAiBlock(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => pluginElementType(editor, BaseAiBlockPlugin),
        }
      ),
      withProbe(
        {
          focusEditor: false,
          icon: <RadicalIcon />,
          isAvailable: (editor) => hasPlugin(editor, EquationPlugin),
          keywords: ['math', 'latex', 'katex', 'formula', '$$'],
          label: 'Equation',
          onSelect: (_editor, tx) => equationUpsert(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => pluginElementType(editor, EquationPlugin),
        }
      ),
      withProbe(
        {
          icon: <PenToolIcon />,
          isAvailable: (editor) => hasPlugin(editor, BoardPlugin),
          keywords: ['draw', 'diagram', 'sketch', 'whiteboard', 'canvas'],
          label: 'Board',
          onSelect: (_editor, tx) =>
            boardInsert(tx, {}, { select: true }) !== undefined,
        },
        {
          kind: 'insert',
          type: (editor) => pluginElementType(editor, BoardPlugin),
        }
      ),
    ],
  },
  {
    group: 'Inline',
    items: [
      withProbe(
        {
          icon: <CalendarIcon />,
          isAvailable: (editor) => hasPlugin(editor, DatePlugin),
          keywords: ['time'],
          label: 'Date',
          onSelect: (_editor, tx) => dateInsert(tx, {}, { select: true }),
        },
        {
          kind: 'inline',
          type: (editor) => pluginElementType(editor, DatePlugin),
        }
      ),
      withProbe(
        {
          icon: <SuperscriptIcon />,
          isAvailable: (editor) => hasPlugin(editor, FootnotePlugin),
          keywords: ['citation', 'fn', 'footnote', '[^]'],
          label: 'Footnote',
          onSelect: (_editor, tx) => footnoteInsert(tx),
        },
        {
          kind: 'inline',
          type: (editor) => pluginElementType(editor, FootnotePlugin),
        }
      ),
      withProbe(
        {
          focusEditor: false,
          icon: <RadicalIcon />,
          isAvailable: (editor) => hasPlugin(editor, InlineEquationPlugin),
          keywords: ['math', 'latex', 'katex', 'formula', '$'],
          label: 'Inline Equation',
          onSelect: (_editor, tx) =>
            inlineEquationInsert(tx, {}, { select: true }),
        },
        {
          kind: 'inline',
          type: (editor) => pluginElementType(editor, InlineEquationPlugin),
        }
      ),
    ],
  },
  {
    group: 'Fields',
    items: [
      fieldSlashItem({
        defaultLabel: 'Signature',
        icon: <PenLineIcon />,
        keywords: ['signature', 'sign'],
        kind: 'signature',
        label: 'Signature field',
      }),
      fieldSlashItem({
        defaultLabel: 'Initials',
        icon: <PenToolIcon />,
        keywords: ['initials', 'initial'],
        kind: 'initials',
        label: 'Initials field',
      }),
      fieldSlashItem({
        defaultLabel: 'Text',
        icon: <TypeIcon />,
        keywords: ['input'],
        kind: 'text',
        label: 'Text field',
      }),
      fieldSlashItem({
        defaultLabel: 'Number',
        icon: <HashIcon />,
        keywords: ['numeric'],
        kind: 'number',
        label: 'Number field',
      }),
      fieldSlashItem({
        defaultLabel: 'Date',
        icon: <CalendarIcon />,
        keywords: ['calendar'],
        kind: 'date',
        label: 'Date field',
      }),
      fieldSlashItem({
        defaultLabel: 'Checkbox',
        icon: <CheckSquareIcon />,
        keywords: ['check', 'boolean'],
        kind: 'checkbox',
        label: 'Checkbox field',
      }),
      fieldSlashItem({
        defaultLabel: 'Choice',
        icon: <ChevronDownIcon />,
        keywords: ['select', 'dropdown'],
        kind: 'choice',
        label: 'Choice field',
      }),
      fieldSlashItem({
        defaultLabel: 'Multiple choice',
        icon: <ListChecksIcon />,
        keywords: ['multi', 'select'],
        kind: 'multiple',
        label: 'Multiple choice field',
      }),
    ],
  },
  {
    group: 'Turn into',
    items: [
      turnIntoLeafItem({
        format: 'text',
        icon: <TypeIcon />,
        isInstalled: (editor) => hasPlugin(editor, ParagraphPlugin),
        keywords: [
          'turn text',
          'turn paragraph',
          'turn p',
          'turntext',
          'turnp',
        ],
        target: 'Text',
      }),
      turnIntoLeafItem({
        format: 'heading-1',
        icon: <Heading1Icon />,
        isInstalled: (editor) => hasHeadingLevel(editor, 1),
        keywords: ['turn h1', 'turnh1', 'turn title'],
        target: 'Heading 1',
      }),
      turnIntoLeafItem({
        format: 'heading-2',
        icon: <Heading2Icon />,
        isInstalled: (editor) => hasHeadingLevel(editor, 2),
        keywords: ['turn h2', 'turnh2', 'turn subtitle'],
        target: 'Heading 2',
      }),
      turnIntoLeafItem({
        format: 'heading-3',
        icon: <Heading3Icon />,
        isInstalled: (editor) => hasHeadingLevel(editor, 3),
        keywords: ['turn h3', 'turnh3', 'turn subtitle'],
        target: 'Heading 3',
      }),
      turnIntoLeafItem({
        format: 'heading-4',
        icon: <Heading4Icon />,
        isInstalled: (editor) => hasHeadingLevel(editor, 4),
        keywords: ['turn h4', 'turnh4', 'turn subheading'],
        target: 'Heading 4',
      }),
      turnIntoLeafItem({
        format: 'heading-5',
        icon: <Heading5Icon />,
        isInstalled: (editor) => hasHeadingLevel(editor, 5),
        keywords: ['turn h5', 'turnh5', 'turn subheading'],
        target: 'Heading 5',
      }),
      turnIntoLeafItem({
        format: 'heading-6',
        icon: <Heading6Icon />,
        isInstalled: (editor) => hasHeadingLevel(editor, 6),
        keywords: ['turn h6', 'turnh6', 'turn subheading'],
        target: 'Heading 6',
      }),
      turnIntoLeafItem({
        format: 'bulleted',
        icon: <ListIcon className="[&:dir(rtl)]:-scale-x-100" />,
        isInstalled: (editor) => hasPlugin(editor, ListPlugin),
        keywords: [
          'turn bullet',
          'turnbullet',
          'turn ul',
          'turnul',
          'turn unordered',
        ],
        target: 'Bulleted list',
      }),
      turnIntoLeafItem({
        format: 'numbered',
        icon: <ListOrdered />,
        isInstalled: (editor) => hasPlugin(editor, ListPlugin),
        keywords: [
          'turn numbered',
          'turnnumber',
          'turnnumbered',
          'turn ol',
          'turnol',
          'turn ordered',
        ],
        target: 'Numbered list',
      }),
      turnIntoLeafItem({
        format: 'task',
        icon: <Square />,
        isInstalled: (editor) => hasPlugin(editor, ListPlugin),
        keywords: [
          'turn todo',
          'turntodo',
          'turn checklist',
          'turncheck',
          'turn task',
          'turntask',
        ],
        target: 'To-do list',
      }),
      withProbe(
        {
          icon: <ChevronRightIcon className="[&:dir(rtl)]:rotate-180" />,
          isAvailable: (editor) =>
            hasPlugin(editor, DetailsPlugin) &&
            !isAboveType(editor, pluginElementType(editor, DetailsPlugin)),
          keywords: [
            'convert',
            'turn toggle',
            'turntoggle',
            'turndetails',
            'turn collapsible',
          ],
          label: `${TURN_INTO_PREFIX}Details`,
          onSelect: (_editor, tx) => detailsToggle(tx),
        },
        {
          kind: 'turn-into',
          type: (editor) => pluginElementType(editor, DetailsPlugin),
        }
      ),
      turnIntoToggleHeadingItem(1),
      turnIntoToggleHeadingItem(2),
      turnIntoToggleHeadingItem(3),
      turnIntoToggleHeadingItem(4),
      withProbe(
        {
          icon: <Code2 />,
          isAvailable: (editor) =>
            hasPlugin(editor, CodeBlockPlugin) &&
            !isAboveType(editor, pluginElementType(editor, CodeBlockPlugin)),
          keywords: [
            'convert',
            'turn code',
            'turncode',
            'turn codeblock',
            'turncodeblock',
          ],
          label: `${TURN_INTO_PREFIX}Code block`,
          onSelect: (_editor, tx) => {
            codeBlockToggle(tx);
          },
        },
        {
          kind: 'turn-into',
          type: (editor) => pluginElementType(editor, CodeBlockPlugin),
        }
      ),
      withProbe(
        {
          icon: <Quote />,
          isAvailable: (editor) =>
            hasPlugin(editor, BlockquotePlugin) &&
            !isAboveType(editor, pluginElementType(editor, BlockquotePlugin)),
          keywords: [
            'convert',
            'turn quote',
            'turnquote',
            'turn blockquote',
            'turnblockquote',
          ],
          label: `${TURN_INTO_PREFIX}Blockquote`,
          onSelect: (editor, tx) => {
            const toggled = blockquoteToggle(tx);

            if (toggled && hasPlugin(editor, ListPlugin)) {
              listClear(tx);
            }

            return toggled;
          },
        },
        {
          kind: 'turn-into',
          type: (editor) => pluginElementType(editor, BlockquotePlugin),
        }
      ),
      withProbe(
        {
          icon: <LightbulbIcon />,
          isAvailable: (editor) =>
            hasPlugin(editor, CalloutPlugin) &&
            !isAboveType(editor, pluginElementType(editor, CalloutPlugin)),
          keywords: ['convert', 'turn callout', 'turncallout', 'turn note'],
          label: `${TURN_INTO_PREFIX}Callout`,
          onSelect: (_editor, tx) => calloutToggle(tx),
        },
        {
          kind: 'turn-into',
          type: (editor) => pluginElementType(editor, CalloutPlugin),
        }
      ),
      turnIntoColumnsItem(2),
      turnIntoColumnsItem(3),
    ],
  },
  {
    group: 'Actions',
    items: [
      withProbe(
        {
          icon: <CopyIcon />,
          keywords: ['dup', 'clone', 'copy block'],
          label: 'Duplicate',
          onSelect: (_editor, tx) => {
            const blk = blockOf(tx);

            if (!blk) return false;

            const insertPos = blk.at + widthOf(tx.state, blk.node);
            insertBlocks(tx, [blk.node], blk.key, 'after');
            select(tx, point(insertPos + 1, blk.root));

            return true;
          },
        },
        { kind: 'duplicate' }
      ),
      withProbe(
        {
          icon: <Trash2Icon />,
          keywords: ['del', 'remove', 'trash'],
          label: 'Delete',
          onSelect: (_editor, tx) => {
            const blk = blockOf(tx);

            if (!blk) return false;

            removeNode(tx, blk.key);

            return true;
          },
        },
        { kind: 'delete' }
      ),
    ],
  },
  {
    group: 'Color',
    items: slashColorItems(),
  },
];

export const isNotInCode = (editor: Editor) =>
  (!hasPlugin(editor, CodeBlockPlugin) ||
    !isAboveType(editor, pluginElementType(editor, CodeBlockPlugin))) &&
  (!hasPlugin(editor, CodePlugin) || !codeIsActive(editor));

const SLASH_BLOCKING_MARKS = [
  'bold',
  'code',
  'fontFamily',
  'fontSize',
  'highlight',
  'italic',
  'kbd',
  'script',
  'strikethrough',
  'sub',
  'subscript',
  'sup',
  'superscript',
  'underline',
] as const;

// Formatting marks only: collaboration marks such as `authored`, `comment` or
// `suggestion` must keep `/` working in Suggesting mode.
const FORMATTING_MARKS = [
  ...SLASH_BLOCKING_MARKS,
  'backgroundColor',
  'color',
] as const;

/**
 * Whether typing `/` should open the slash menu: not in code, and not while
 * the caret carries a non-color formatting mark, where `/` is usually prose
 * (`and/or`). Color marks stay eligible so colored blocks can recolor or reset
 * via `/red` or `/default`.
 */
export const canTriggerSlash = (editor: Editor) => {
  if (!isNotInCode(editor)) return false;

  const range = rangeOf(selectionOf(editor));
  const marks = range ? marksAt(editor.state, range.anchor) : null;

  return !marks || !SLASH_BLOCKING_MARKS.some((key) => Boolean(marks[key]));
};

const mergeGroups = (appItems: readonly SlashItem[]): readonly Group[] => {
  if (appItems.length === 0) return groups;

  const appByLabel = new Map<string, SlashItem>();

  for (const item of appItems) {
    appByLabel.set(item.label, item);
  }

  const placed = new Set<string>();
  const builtInGroupNames = new Set(groups.map(({ group }) => group));
  const customGroupNames = [
    ...new Set(
      [...appByLabel.values()]
        .map(({ group }) => group)
        .filter((group) => !builtInGroupNames.has(group))
    ),
  ];
  const groupNames = [...customGroupNames, ...groups.map(({ group }) => group)];

  return groupNames.map((group) => {
    const builtIn = groups.find((each) => each.group === group)?.items ?? [];
    const items: Item[] = [];

    for (const item of builtIn) {
      const appOverride = appByLabel.get(item.label);

      if (!appOverride) {
        items.push(item);
      } else if (appOverride.group === group) {
        const rest = { ...appOverride };
        delete (rest as { group?: unknown }).group;
        const Icon = appOverride.icon;
        items.push({ ...rest, icon: <Icon /> });
        placed.add(appOverride.label);
      }
    }

    for (const item of appByLabel.values()) {
      if (item.group !== group || placed.has(item.label)) continue;

      const rest = { ...item };
      delete (rest as { group?: unknown }).group;
      const Icon = item.icon;
      items.push({ ...rest, icon: <Icon /> });
      placed.add(item.label);
    }

    return { group, items };
  });
};

const SLASH_RUN_REFUSED = new Error('slash-run-refused');

const isBlockEmptyAfterDelete = (
  editor: Editor,
  block: NonNullable<ReturnType<typeof blockOf>>,
  matchRange?: Span | null
) => {
  if (block.node.children.some((child) => isElementNode(child))) {
    return false;
  }

  const blockTextLength = textOf(editor, block.key).length;

  if (blockTextLength === 0) return true;
  if (!matchRange) return false;

  const matchTextLength = textOf(editor, matchRange).length;

  return blockTextLength <= matchTextLength;
};

const computeRefusedSlashLabels = (
  allGroups: readonly Group[],
  editor: Editor,
  matchRange?: Span | null
) => {
  const selection = selectionOf(editor);
  const block = selection ? blockOf(editor) : null;
  const { readOnly } = editor;
  const refused = new Set<string>();

  if (readOnly) {
    for (const { items } of allGroups) {
      for (const item of items) {
        if (
          (item.isAvailable?.(editor) ?? true) &&
          (item.onSelect || item.onRun || item.block)
        ) {
          refused.add(item.label);
        }
      }
    }

    return refused;
  }

  // `SlashCombobox` passes `matchRange` right after typing `/`, which
  // `ComboboxOwner` already proved writable. Callers without `matchRange`
  // (such as `EditorCommandBar`) check writability once up front.
  const range = rangeOf(selection);
  const blockWritable =
    !block ||
    Boolean(matchRange) ||
    !selection ||
    editor.can((tx) => {
      if (range) {
        const start = ends(range);
        insertText(tx, ' ', {
          anchor: point(start.from, start.root),
          focus: point(start.from, start.root),
        });
      } else {
        removeNode(tx, block.key);
      }
    });

  if (block && !blockWritable) {
    for (const { items } of allGroups) {
      for (const item of items) {
        if (
          (item.isAvailable?.(editor) ?? true) &&
          (item.onSelect || item.onRun || item.block)
        ) {
          refused.add(item.label);
        }
      }
    }

    return refused;
  }

  const blockNode = block?.node;
  const inSummary = Boolean(
    blockNode &&
    hasPlugin(editor, DetailsSummaryPlugin) &&
    blockNode.type === pluginElementType(editor, DetailsSummaryPlugin)
  );
  const emptyAfterDelete = block
    ? isBlockEmptyAfterDelete(editor, block, matchRange)
    : false;
  const buildProbeNode = (type: string): ElementNode => {
    const spec = editor.state.schema.nodes[type];
    const paragraphType = hasPlugin(editor, ParagraphPlugin)
      ? pluginElementType(editor, ParagraphPlugin)
      : 'paragraph';
    const emptyParagraph: ElementNode = {
      children: [{ text: '' }],
      type: paragraphType,
    };
    if (!spec || spec.void) {
      return { children: [{ text: '' }], type };
    }
    const content = spec.content ?? '';
    if (content.includes('summary')) {
      const summaryType = hasPlugin(editor, DetailsSummaryPlugin)
        ? pluginElementType(editor, DetailsSummaryPlugin)
        : 'summary';
      return {
        children: [
          { children: [{ text: '' }], type: summaryType },
          emptyParagraph,
        ],
        type,
      };
    }
    if (
      content.includes('block') &&
      !content.includes('text') &&
      !content.includes('inline')
    ) {
      return { children: [emptyParagraph], type };
    }
    if (content.includes('tableRow') || content.includes('tr')) {
      const rowType = editor.state.schema.nodes.tableRow ? 'tableRow' : 'tr';
      const cellType = editor.state.schema.nodes.tableCell ? 'tableCell' : 'td';
      return {
        children: [
          {
            children: [{ children: [emptyParagraph], type: cellType }],
            type: rowType,
          },
        ],
        type,
      };
    }
    if (content.includes('column')) {
      const itemType = hasPlugin(editor, ColumnItemPlugin)
        ? pluginElementType(editor, ColumnItemPlugin)
        : 'column';
      return {
        children: [
          { children: [emptyParagraph], type: itemType },
          { children: [emptyParagraph], type: itemType },
        ],
        type,
      };
    }
    if (type === INLINE_TAB_GROUP_TYPE) {
      return {
        children: [
          {
            children: [emptyParagraph],
            title: 'Tab 1',
            type: INLINE_TAB_ITEM_TYPE,
          },
        ],
        type,
      };
    }
    return { children: [{ text: '' }], type };
  };

  const placeCache = new Map<string, boolean>();
  const canPlaceType = (type: string, mode: 'after' | 'replace') => {
    if (!block) return false;

    const cacheKey = `${mode}:${type}`;
    const cached = placeCache.get(cacheKey);

    if (cached !== undefined) return cached;

    const probeNode = buildProbeNode(type);
    const allowed =
      Boolean(editor.state.schema.nodes[type]) &&
      editor.can((tx) => {
        if (mode === 'replace') {
          replace(
            tx,
            block.at,
            block.at + widthOf(tx.state, block.node),
            block.root,
            [probeNode],
            'precise'
          );
        } else {
          const insertPos = block.at + widthOf(tx.state, block.node);
          replace(tx, insertPos, insertPos, block.root, [probeNode], 'precise');
        }
      });

    placeCache.set(cacheKey, allowed);

    return allowed;
  };
  let canResetToList: boolean | undefined;
  const checkTurnIntoList = () => {
    if (canResetToList !== undefined) return canResetToList;
    if (!block) {
      canResetToList = false;

      return false;
    }

    const paragraphType = hasPlugin(editor, ParagraphPlugin)
      ? pluginElementType(editor, ParagraphPlugin)
      : 'paragraph';

    canResetToList = canPlaceType(paragraphType, 'replace');

    return canResetToList;
  };
  let canDuplicate: boolean | undefined;
  let canDelete: boolean | undefined;

  for (const { items } of allGroups) {
    for (const item of items) {
      if (!(item.isAvailable?.(editor) ?? true)) continue;

      const { block: buildBlock, canRun, label, onSelect } = item;
      const placeholder = buildBlock?.(editor);

      if (placeholder) {
        if (!blockNode || !block) {
          refused.add(label);
        } else if (
          editor.state.schema.nodes[placeholder.type]?.inline === true
        ) {
          if (
            editor.state.schema.nodes[blockNode.type]?.void === true ||
            editor.state.schema.nodes[blockNode.type]?.content === 'text*'
          ) {
            refused.add(label);
          }
        } else if (
          !canPlaceType(
            placeholder.type,
            emptyAfterDelete ? 'replace' : 'after'
          )
        ) {
          refused.add(label);
        }
        continue;
      }

      const probe = BUILT_IN_SCHEMA_PROBES.get(item);

      if (probe) {
        let allowed = true;

        if (!blockNode || !block) {
          allowed = false;
        } else if (probe.kind === 'insert') {
          if (inSummary && probe.summarySafe) {
            allowed = true;
          } else {
            const targetType = probe.type(editor);

            allowed = inSummary
              ? canPlaceType(targetType, 'after')
              : canPlaceType(
                  targetType,
                  emptyAfterDelete ? 'replace' : 'after'
                );
          }
        } else if (probe.kind === 'turn-into') {
          allowed =
            inSummary && probe.summarySafe
              ? true
              : canPlaceType(probe.type(editor), 'replace');
        } else if (probe.kind === 'turn-into-list') {
          allowed = inSummary ? true : checkTurnIntoList();
        } else if (probe.kind === 'inline') {
          allowed =
            Boolean(editor.state.schema.nodes[probe.type(editor)]) &&
            editor.state.schema.nodes[blockNode.type]?.void !== true &&
            editor.state.schema.nodes[blockNode.type]?.content !== 'text*';
        } else if (probe.kind === 'mark') {
          const plugin =
            probe.key === 'color' ? FontColorPlugin : FontBackgroundColorPlugin;

          allowed =
            hasPlugin(editor, plugin) &&
            editor.state.schema.nodes[blockNode.type]?.void !== true &&
            (!hasPlugin(editor, CodeBlockPlugin) ||
              (blockNode.type !== pluginElementType(editor, CodeBlockPlugin) &&
                !isAboveType(
                  editor,
                  pluginElementType(editor, CodeBlockPlugin)
                )));
        } else if (probe.kind === 'duplicate') {
          canDuplicate ??=
            inSummary ||
            editor.can((tx) => {
              const insertPos = block.at + widthOf(tx.state, block.node);
              replace(
                tx,
                insertPos,
                insertPos,
                block.root,
                [blockNode],
                'precise'
              );
            });
          allowed = canDuplicate;
        } else if (probe.kind === 'delete') {
          canDelete ??=
            inSummary ||
            editor.can((tx) => {
              removeNode(tx, block.key);
            });
          allowed = canDelete;
        }

        if (!allowed) refused.add(label);
        continue;
      }

      if (onSelect && !editor.can((tx) => onSelect(editor, tx))) {
        refused.add(label);
        continue;
      }
      if (canRun && !editor.can((tx) => canRun(editor, tx))) {
        refused.add(label);
      }
    }
  }

  return refused;
};

const getAvailableGroups = (
  allGroups: readonly Group[],
  editor: Editor,
  refused: ReadonlySet<string>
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
 * (respecting locks, Suggesting mode, read-only, schema placement, and
 * `editor.can` dry-runs). Used by `EditorCommandBar` so `Cmd+Shift+K` stays
 * available when the caret rests on inline code or inside a code block.
 */
export function getAvailableSlashGroups(
  editor: Editor,
  appItems: readonly SlashItem[] = []
): readonly SlashMenuGroup[] {
  const allGroups = mergeGroups(appItems);
  const refused = computeRefusedSlashLabels(allGroups, editor);

  return getAvailableGroups(allGroups, editor, refused);
}

type PendingSlashCommand = {
  anchor: Anchor;
  anchorRect: DOMRect;
  inlineArg: string;
  item: SlashMenuItem;
};

type SlashImageFallbackRequest = {
  host: HTMLElement | null;
  queryAnchor: Anchor | null;
  replaceEmpty: boolean;
  selectionAnchor: Anchor | null;
};

type SlashImageFallbackOptions = {
  queryRange?: Span | null;
  replaceEmpty?: boolean;
};

const captureSelectionAnchor = (editor: Editor): Anchor | null => {
  const range = rangeOf(selectionOf(editor));

  return range ? editor.doc.anchor(range) : null;
};

const releaseImageFallbackAnchors = (
  _request: SlashImageFallbackRequest | null | undefined
) => {};

const insertImageFallback = (
  editor: Editor,
  request: SlashImageFallbackRequest,
  rawUrl: string
): boolean => {
  if (editor.readOnly || !hasPlugin(editor, ImagePlugin)) {
    return false;
  }

  const resolved = resolveImageFallbackUrl(editor, rawUrl);

  if (!resolved) {
    toast.error(
      'Enter a valid image URL or choose a PNG, JPEG, GIF, WebP, AVIF, or BMP image.'
    );

    return false;
  }

  try {
    editor.update((tx) => {
      if (request.queryAnchor) {
        const queryRange = tx.state.doc.locate(request.queryAnchor).pieces[0];

        if (queryRange) {
          const { from, root } = ends(queryRange);
          if (!isCollapsed(queryRange)) {
            deleteRange(tx, queryRange);
          }
          select(tx, point(from, root));
        }
      } else if (request.selectionAnchor) {
        const selectionRange = tx.state.doc.locate(request.selectionAnchor)
          .pieces[0];

        if (selectionRange) {
          select(tx, selectionRange);
        }
      }

      const hasSelection = Boolean(tx.state.selection);
      const insertOptions = hasSelection
        ? request.replaceEmpty
          ? { replaceEmpty: true as const, select: true as const }
          : { select: true as const }
        : { at: point(tx.state.doc.size()), select: true as const };

      const inserted =
        resolved.kind === 'normalized'
          ? imageInsert(tx, { url: rawUrl.trim() }, insertOptions)
          : insertOrReplaceBlock(
              tx,
              {
                children: [{ text: '' }],
                type: pluginElementType(editor, ImagePlugin),
                url: resolved.url,
              },
              {
                replaceEmpty: Boolean(hasSelection && request.replaceEmpty),
                select: true,
              }
            );

      if (!inserted) {
        throw SLASH_RUN_REFUSED;
      }
    });
  } catch (error) {
    if (error === SLASH_RUN_REFUSED) {
      toast.error('This image cannot be inserted here.');

      return false;
    }

    throw error;
  }

  return true;
};

export function SlashCombobox(slotProps: SlotProps) {
  const { mounted } = slotProps;
  const editor = useEditor();
  const editableRef = React.useMemo(
    () => ({
      current:
        typeof HTMLDivElement !== 'undefined' &&
        mounted?.host instanceof HTMLDivElement
          ? mounted.host
          : null,
    }),
    [mounted]
  );
  const [pending, setPending] = React.useState<PendingSlashCommand | null>(
    null
  );

  const openParameterized = React.useCallback(
    (item: SlashMenuItem, matchRange: Span, inlineArg: string) => {
      const anchorRect =
        resolveRangeRect(editor, matchRange) ??
        mounted?.host.getBoundingClientRect() ??
        new DOMRect(0, 0, 0, 0);
      const anchor = editor.doc.anchor(matchRange);

      setPending({ anchor, anchorRect, inlineArg, item });
    },
    [editor, mounted]
  );

  const cancelPending = React.useCallback(() => {
    setPending(null);
    plateFocusEditor(editor);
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
        <SlashQueryHint {...slotProps} />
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
            const range = editor.doc.locate(current.anchor).pieces[0];

            if (range && !editor.readOnly) {
              try {
                editor.update((tx) => {
                  const { from, root } = ends(range);
                  if (!isCollapsed(range)) {
                    deleteRange(tx, range);
                  }
                  select(tx, point(from, root));

                  if (current.item.onRun?.(editor, tx, values) === false) {
                    throw SLASH_RUN_REFUSED;
                  }
                });
              } catch (error) {
                if (error !== SLASH_RUN_REFUSED) throw error;
              }
            }
            if (current.item.focusEditor !== false) {
              plateFocusEditor(editor);
            }
          }}
        />
      ) : null}

      <SlashImageFallbackDialog {...slotProps} />
    </>
  );
}

function SlashImageFallbackDialog({ mounted }: SlotProps) {
  const editor = useEditor();
  const host = mounted?.host ?? null;
  const open = useViewStore(
    SlashPlugin,
    (state) =>
      state.imageFallback?.host != null && host === state.imageFallback.host
  );
  const restoreFocusRef = React.useRef(false);

  React.useEffect(
    () => () => {
      if (
        host !== null &&
        hasPlugin(editor, SlashPlugin) &&
        getPluginViewStore(editor, SlashPlugin).get('imageFallback')?.host ===
          host
      ) {
        closeSlashImageFallback(editor);
      }
    },
    [editor, host]
  );

  const handleOpenChange = (value: boolean) => {
    restoreFocusRef.current = !value;
    if (!value) closeSlashImageFallback(editor);
  };

  const restoreEditorFocus = React.useCallback(() => {
    if (!restoreFocusRef.current) return;

    queueMicrotask(() => {
      if (!restoreFocusRef.current) return;

      restoreFocusRef.current = false;

      if (!editor.readOnly) plateFocusEditor(editor);
    });
  }, [editor]);

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent
        className="gap-5"
        data-slot="slash-image-fallback-dialog"
      >
        <SlashImageFallbackDialogContent
          onCloseUnmount={restoreEditorFocus}
          onSubmit={(url) => {
            restoreFocusRef.current = true;
            if (submitSlashImageFallback(editor, url)) {
              handleOpenChange(false);
            } else {
              restoreFocusRef.current = false;
            }
          }}
        />
      </AlertDialogContent>
    </AlertDialog>
  );
}

function SlashImageFallbackDialogContent({
  onCloseUnmount,
  onSubmit,
}: {
  onCloseUnmount: () => void;
  onSubmit: (url: string) => void;
}) {
  const [url, setUrl] = React.useState('');
  const [fileError, setFileError] = React.useState<string | null>(null);
  const [readingFile, setReadingFile] = React.useState(false);
  const urlInputId = React.useId();
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => onCloseUnmount, [onCloseUnmount]);

  const handleFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];

    event.target.value = '';
    if (!file) return;

    setFileError(null);
    setReadingFile(true);
    try {
      const result = await readLocalRasterImage(file);

      if (!result.ok) {
        setFileError(result.error);
        toast.error(result.error);

        return;
      }

      onSubmit(result.dataUrl);
    } finally {
      setReadingFile(false);
    }
  };

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>Insert Image</AlertDialogTitle>
        <AlertDialogDescription>
          Paste an image URL or choose a local image file.
        </AlertDialogDescription>
      </AlertDialogHeader>

      <div className="flex flex-col gap-3">
        <div className="relative w-full focus-within:[&>label]:pointer-events-none focus-within:[&>label]:top-0 focus-within:[&>label]:cursor-default focus-within:[&>label]:text-xs focus-within:[&>label]:font-medium focus-within:[&>label]:text-foreground">
          <label
            className="absolute top-1/2 block -translate-y-1/2 cursor-text px-1 text-sm text-muted-foreground transition-[top,font-size,color] has-[+input:not(:placeholder-shown)]:pointer-events-none has-[+input:not(:placeholder-shown)]:top-0 has-[+input:not(:placeholder-shown)]:cursor-default has-[+input:not(:placeholder-shown)]:text-xs has-[+input:not(:placeholder-shown)]:font-medium has-[+input:not(:placeholder-shown)]:text-foreground"
            htmlFor={urlInputId}
          >
            <span className="inline-flex bg-background px-2">Image URL</span>
          </label>
          <Input
            id={urlInputId}
            className="w-full"
            value={url}
            onChange={(e) => {
              setFileError(null);
              setUrl(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onSubmit(url);
              }
            }}
            placeholder=""
            type="url"
            autoFocus
          />
        </div>

        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="h-px flex-1 bg-border" />
          <span>or</span>
          <span className="h-px flex-1 bg-border" />
        </div>

        <input
          accept={ACCEPTED_RASTER_IMAGE_ACCEPT}
          aria-label="Choose image file"
          className="sr-only"
          data-slot="slash-image-file-input"
          ref={fileInputRef}
          type="file"
          onChange={(e) => {
            void handleFileChange(e);
          }}
        />
        <Button
          disabled={readingFile}
          type="button"
          variant="outline"
          onClick={() => {
            fileInputRef.current?.click();
          }}
        >
          <ImageUpIcon className="size-4" />
          {readingFile ? 'Reading image…' : 'Choose image file'}
        </Button>

        {fileError ? (
          <p className="text-xs text-destructive" role="alert">
            {fileError}
          </p>
        ) : null}
      </div>

      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction
          disabled={readingFile}
          onClick={(e) => {
            e.preventDefault();
            onSubmit(url);
          }}
        >
          Accept
        </AlertDialogAction>
      </AlertDialogFooter>
    </>
  );
}

function SlashQueryHint({ mounted }: SlotProps) {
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
    const editable = mounted?.host ?? null;
    const view = editable?.ownerDocument.defaultView;

    if (!range || !editable || !view) {
      return undefined;
    }

    let retryFrame: number | undefined;
    let retried = false;
    const measure = () => {
      const rect = resolveRangeRect(editor, range);

      if (!rect) {
        setHint(null);
        // Custom React block components without `domSpec` can commit the new `/`
        // text after `afterEditable`'s layout effect, so retry once on paint.
        if (!retried && retryFrame === undefined) {
          retried = true;
          retryFrame = view.requestAnimationFrame(() => {
            retryFrame = undefined;
            measure();
          });
        }

        return;
      }

      retried = false;
      if (retryFrame !== undefined) {
        view.cancelAnimationFrame(retryFrame);
        retryFrame = undefined;
      }

      const domPoint = mountedOf(editor)?.view.toDOM(range.anchor) ?? null;
      const anchorNode = domPoint ? domPoint[0] : undefined;
      const typographyElement =
        anchorNode instanceof view.Element
          ? anchorNode
          : (anchorNode?.parentElement ?? editable);
      const { direction, fontFamily, fontSize, fontWeight, letterSpacing } =
        view.getComputedStyle(typographyElement);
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
          fontWeight,
          height: rect.height + 4,
          letterSpacing,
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
    const stopResize = observeResize(editable, measure);
    view.addEventListener('scroll', measure, true);
    view.addEventListener('resize', measure);

    return () => {
      if (retryFrame !== undefined) {
        view.cancelAnimationFrame(retryFrame);
      }
      stopResize();
      view.removeEventListener('scroll', measure, true);
      view.removeEventListener('resize', measure);
    };
  }, [editor, empty, mounted, range]);

  if (!range || !hint) return null;

  return createPortal(
    <span
      aria-hidden="true"
      className="pointer-events-none fixed z-40 rounded-md bg-foreground/5 whitespace-nowrap text-muted-foreground select-none dark:bg-foreground/7 print:hidden"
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
    matchRange: Span,
    inlineArg: string
  ) => void;
}) {
  const editor = useEditor();

  if (hasPlugin(editor, UploadPlugin)) {
    return (
      <UploadAwareSlashComboboxContent
        onOpenParameterized={onOpenParameterized}
      />
    );
  }

  return (
    <SlashComboboxContentView
      hasUploadHandler={false}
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
    matchRange: Span,
    inlineArg: string
  ) => void;
}) {
  const uploadRules = usePluginStore(UploadPlugin, 'rules');
  const hasUploadHandler = usePluginStore(
    UploadPlugin,
    (state) => state.upload !== null
  );

  return (
    <SlashComboboxContentView
      hasUploadHandler={hasUploadHandler}
      uploadRules={uploadRules}
      onOpenParameterized={onOpenParameterized}
    />
  );
}

function SlashComboboxContentView({
  hasUploadHandler,
  onOpenParameterized,
  uploadRules,
}: {
  hasUploadHandler: boolean;
  onOpenParameterized: (
    item: SlashMenuItem,
    matchRange: Span,
    inlineArg: string
  ) => void;
  uploadRules: unknown;
}) {
  const editor = useEditor();
  const modelEditor = useEditor();
  const query = useInlineComboboxQuery();
  const match = useInlineComboboxMatch();
  const dismiss = useInlineComboboxDismiss();
  const appItems = usePluginStore(SlashPlugin, 'items');
  const allGroups = React.useMemo(() => mergeGroups(appItems), [appItems]);
  const initialMatchRange = match?.range ?? null;
  const initialMatchRangeRef = React.useRef<Span | null>(initialMatchRange);
  // This content mounts when the menu opens, so each item's insert is dry-run
  // once per open (and when upload state or app items change) rather than on
  // every query keystroke.
  const [refused, setRefused] = React.useState(() =>
    computeRefusedSlashLabels(allGroups, editor, initialMatchRange)
  );
  const previousRefusalInputsRef = React.useRef({
    allGroups,
    editor,
    hasUploadHandler,
    uploadRules,
  });

  React.useEffect(() => {
    const previous = previousRefusalInputsRef.current;

    if (
      previous.allGroups === allGroups &&
      previous.editor === editor &&
      previous.hasUploadHandler === hasUploadHandler &&
      previous.uploadRules === uploadRules
    ) {
      return undefined;
    }

    previousRefusalInputsRef.current = {
      allGroups,
      editor,
      hasUploadHandler,
      uploadRules,
    };

    let cancelled = false;

    queueMicrotask(() => {
      if (cancelled) return;
      setRefused(
        computeRefusedSlashLabels(
          allGroups,
          editor,
          initialMatchRangeRef.current
        )
      );
    });

    return () => {
      cancelled = true;
    };
  }, [allGroups, editor, hasUploadHandler, uploadRules]);
  const availableGroups = React.useMemo(
    () => getAvailableGroups(allGroups, editor, refused),
    [allGroups, editor, refused]
  );
  const trimmedQuery = query.trim();
  const { inlineArg, itemByLabel, sections } = React.useMemo(() => {
    if (!trimmedQuery) {
      return {
        inlineArg: '',
        itemByLabel: null as Map<string, SlashMenuItem> | null,
        sections: availableGroups,
      };
    }

    const flatAvailable = availableGroups.flatMap(({ group, items }) =>
      items.map((item) => ({ group, item }))
    );
    const searchable = flatAvailable.map(({ group, item }) => ({
      ...item,
      group,
    }));
    const rankedAcrossGroups = rankOptions(searchable, query);
    const paramMatch =
      rankedAcrossGroups.length === 0
        ? matchParameterizedCommand(query, searchable)
        : null;

    return {
      inlineArg: paramMatch?.inlineArg ?? '',
      itemByLabel: new Map(flatAvailable.map(({ item }) => [item.label, item])),
      sections: [
        {
          group: undefined,
          items: paramMatch ? [paramMatch.command] : rankedAcrossGroups,
        },
      ],
    };
  }, [availableGroups, query, trimmedQuery]);
  const canUseImageFallback =
    !acceptsUpload(editor, 'image') && hasPlugin(editor, SlashPlugin);

  return (
    <InlineComboboxContent
      className="max-h-[min(26rem,var(--popover-available-height,26rem))] w-[324px] max-w-[calc(100vw-16px)] rounded-xl border border-border/80 shadow-[0_12px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-1px_rgba(0,0,0,0.06)] ring-0 dark:shadow-[0_12px_28px_-6px_rgba(0,0,0,0.45)]"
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
          <kbd className="font-sans text-muted-foreground">esc</kbd>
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
            const originalItem = itemByLabel?.get(label) ?? item;
            const usesImageFallback =
              !hasArgs &&
              canUseImageFallback &&
              BUILT_IN_IMAGE_FALLBACK_ITEMS.has(originalItem);
            const isTurnInto = label.startsWith(TURN_INTO_PREFIX);
            const displayLabel = isTurnInto
              ? label.slice(TURN_INTO_PREFIX.length)
              : label;

            const titleRow = (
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
                  <span className='rounded bg-muted px-1 py-0.5 font-mono [font-feature-settings:"liga"_0,"calt"_0] text-xs text-muted-foreground [font-variant-ligatures:none]'>
                    {args.map((arg) => arg.name).join(' · ')}
                  </span>
                ) : null}
              </div>
            );

            return (
              <InlineComboboxItem
                key={label}
                className={cn(
                  "group/slash-item gap-2.5 rounded-md px-1.5 [&_svg:not([class*='size-'])]:size-3.5",
                  description ? 'h-auto py-1.5' : 'h-[30px] min-h-0 py-0'
                )}
                complete={!hasArgs && !usesImageFallback}
                focusEditor={hasArgs || usesImageFallback ? false : focusEditor}
                onClick={() => {
                  if (hasArgs) {
                    if (!match) return;
                    const { range } = match;
                    const resolvedInlineArg =
                      inlineArg ||
                      (matchParameterizedCommand(query, [item])?.inlineArg ??
                        '');

                    dismiss();
                    onOpenParameterized(item, range, resolvedInlineArg);
                  } else if (usesImageFallback) {
                    const queryRange = match?.range ?? null;

                    dismiss();
                    openSlashImageFallback(editor, {
                      queryRange,
                      replaceEmpty: true,
                    });
                  } else {
                    recordSlashColor(editor, modelEditor, originalItem);
                    onClick?.(editor);
                  }
                }}
                onSelect={
                  hasArgs || usesImageFallback
                    ? undefined
                    : (tx) => onSelect?.(editor, tx)
                }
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
                    {titleRow}
                    <div className="truncate text-xs text-muted-foreground">
                      {description}
                    </div>
                  </div>
                ) : (
                  titleRow
                )}
                {shortcut ? (
                  <span
                    aria-hidden="true"
                    className='ms-auto shrink-0 ps-3 font-mono [font-feature-settings:"liga"_0,"calt"_0] text-xs font-medium text-muted-foreground [font-variant-ligatures:none] group-data-[active-item=true]/slash-item:text-accent-foreground'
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

/** Closes the slash image fallback dialog in `editor`'s active view. */
export function closeSlashImageFallback(editor: Editor): void {
  if (!hasPlugin(editor, SlashPlugin)) return;
  releaseImageFallbackAnchors(
    getPluginViewStore(editor, SlashPlugin).get('imageFallback')
  );
  getPluginViewStore(editor, SlashPlugin).set({ imageFallback: null });
}

/** Opens the slash image fallback dialog in `editor`'s active view. */
export function openSlashImageFallback(
  editor: Editor,
  options: SlashImageFallbackOptions = {}
): boolean {
  if (editor.readOnly || !hasPlugin(editor, ImagePlugin)) {
    return false;
  }
  if (!hasPlugin(editor, SlashPlugin)) return false;

  closeSlashImageFallback(editor);
  const queryAnchor = options.queryRange
    ? editor.doc.anchor(options.queryRange)
    : null;

  getPluginViewStore(editor, SlashPlugin).set({
    imageFallback: {
      host: getEditableElement(editor),
      queryAnchor,
      replaceEmpty: options.replaceEmpty ?? true,
      selectionAnchor: queryAnchor ? null : captureSelectionAnchor(editor),
    },
  });

  return true;
}

/** Submits a URL for the open slash image fallback dialog. */
export function submitSlashImageFallback(
  editor: Editor,
  rawUrl: string
): boolean {
  if (!hasPlugin(editor, SlashPlugin)) return false;
  const request = getPluginViewStore(editor, SlashPlugin).get('imageFallback');

  if (!request || !insertImageFallback(editor, request, rawUrl)) {
    return false;
  }

  closeSlashImageFallback(editor);

  return true;
}

const SlashPluginBase = definePlugin({
  key: 'slashCommand',
  build() {
    return [
      provide(pluginStoreFacet, {
        key: 'slashCommand',
        initialState: (): { items: readonly SlashItem[] } => ({
          items: [],
        }),
        initialViewState: (): {
          imageFallback: SlashImageFallbackRequest | null;
        } => ({
          imageFallback: null,
        }),
      }),
      slotView('afterEditable', SlashCombobox),
      override(InsertText, ({ input, next, tx }) => {
        if (input !== '/') return next();

        const range = rangeOf(tx.state.selection);

        if (!range || !isCollapsed(range)) {
          return next();
        }
        if (
          hasPlugin(tx, CodeBlockPlugin) &&
          findAbove(
            tx,
            (node) => node.type === pluginElementType(tx, CodeBlockPlugin),
            range.anchor
          )
        ) {
          return next();
        }

        const block = blockOf(tx, range.anchor);

        if (!block) return next();

        // Clear lingering formatting marks (for example after Cmd+A + Backspace)
        // when `/` starts an empty block, while keeping non-empty prose like
        // `**and/**` formatted and closed.
        if (
          textOf(tx, block.key) !== '' ||
          !block.node.children.every((child) => isTextNode(child))
        ) {
          return next();
        }

        const marks = marksAt(tx.state, range.anchor);
        const activeMarks = FORMATTING_MARKS.filter((key) =>
          Boolean(marks[key])
        );

        if (activeMarks.length === 0) return next();

        for (const key of activeMarks) {
          setMark(tx, key, null);
        }

        return next();
      }),
    ];
  },
});

export const SlashPlugin = SlashPluginBase as typeof SlashPluginBase & {
  readonly __store?: { items: readonly SlashItem[] };
  readonly __viewStore?: { imageFallback: SlashImageFallbackRequest | null };
};

export const SlashKit = [SlashPlugin];
