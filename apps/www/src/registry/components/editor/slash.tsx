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
  BaseBlockquotePlugin,
  BaseCodeBlockPlugin,
  BaseCodePlugin,
  BaseFontBackgroundColorPlugin,
  BaseFontColorPlugin,
  BaseHeadingPlugin,
  BaseHorizontalRulePlugin,
  BaseListPlugin,
  BaseParagraphPlugin,
  editorCommands,
  type ElementNode,
  type Path,
  type PluginTransaction,
  type Range,
  isElementNode,
  isElementType,
  isNodeSelection,
  isPoint,
  isRange,
  isTextNode,
  pathCompare,
  pathNext,
  pointEquals,
  rangeEquals,
  rangeIsCollapsed,
  rangeStart,
  selectionRoot,
  blocksDuplicate,
  blocksInsert,
  blocksReset,
  focusEditor as plateFocusEditor,
  getEditableElement,
  marksAdd,
  marksGet,
  marksRemove,
  nodesAbove,
  nodesBlock,
  nodesGet,
  nodesRemove,
  nodesSet,
  nodesSome,
  rangesGet,
  resolveDOMPoint,
  resolveRangeRect,
  schemaCanPlace,
  selectionGet,
  selectionSet,
  textDelete,
  textInsert,
  textString,
  blockquoteToggle,
  blockquoteUpsert,
  codeBlockToggle,
  codeBlockUpsert,
  fontBackgroundColorValue,
  fontColorValue,
  horizontalRuleUpsert,
  listClear,
  listUpsert,
  paragraphUpsert,
  codeIsActive,
  headingSetLevel,
  headingUpsert,
} from 'platejs';
import { AIPlugin, aiShow } from 'platejs/ai/react';
import { BaseBoardPlugin, boardInsert } from 'platejs/board';
import {
  BaseCalloutPlugin,
  calloutToggle,
  calloutUpsert,
} from 'platejs/callout';
import {
  BaseColumnGroupPlugin,
  BaseColumnItemPlugin,
  columnGroupToggle,
  columnGroupUpsert,
} from 'platejs/column';
import { BaseDatePlugin, dateInsert } from 'platejs/date';
import {
  BaseDetailsPlugin,
  BaseDetailsSummaryPlugin,
  detailsToggle,
  detailsUpsert,
  detailsWrap,
} from 'platejs/details';
import {
  BaseFieldPlugin,
  type FieldKind,
  fieldInsert,
  fieldList,
} from 'platejs/field';
import { BaseFootnotePlugin, footnoteInsert } from 'platejs/footnote';
import {
  BaseEquationPlugin,
  BaseInlineEquationPlugin,
  equationUpsert,
  inlineEquationInsert,
} from 'platejs/math';
import {
  BaseAudioPlugin,
  BaseFilePlugin,
  BaseImagePlugin,
  BaseMediaEmbedPlugin,
  BaseVideoPlugin,
  imageInsert,
  imageNormalizeUrl,
} from 'platejs/media';
import {
  type EditableSiblingProps,
  type Editor,
  definePlugin,
  useEditor,
  useModelEditor,
  usePluginStore,
  useViewStore,
} from 'platejs/react';
import { BaseTablePlugin, tableUpsert } from 'platejs/table';
import { BaseTocPlugin, tocUpsert } from 'platejs/toc';
import {
  BaseUploadPlugin,
  type UploadKind,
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

type CanTransaction = PluginTransaction;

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

const columnsItem = (columns: 2 | 3): Item =>
  withProbe(
    {
      icon: columns === 2 ? <Columns2Icon /> : <Columns3Icon />,
      // Column groups do not nest, so the insert is a no-op inside a column.
      isAvailable: (editor) =>
        editor.plugin(BaseColumnGroupPlugin).installed &&
        !nodesAbove(editor, { type: BaseColumnItemPlugin }),
      keywords: ['col', 'layout'],
      label: `${columns} columns`,
      onSelect: (_editor, tx) =>
        columnGroupUpsert(tx, { columns }, { select: true }),
    },
    {
      kind: 'insert',
      type: (editor) => editor.plugin(BaseColumnGroupPlugin).schema.type,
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
  const upload = editor.plugin(BaseUploadPlugin);

  return (
    upload.installed &&
    upload.store.get('upload') !== null &&
    upload.store.get('accept', kind) !== null
  );
};

const resolveImageFallbackUrl = (
  editor: Editor,
  rawUrl: string
): Readonly<{ kind: 'data' | 'normalized'; url: string }> | null => {
  const media = editor.plugin(BaseImagePlugin);
  const trimmed = rawUrl.trim();

  if (!media.installed || !trimmed) return null;

  const normalized = imageNormalizeUrl(editor, trimmed);

  if (normalized) {
    return { kind: 'normalized', url: normalized.url };
  }

  const { isUrl: customIsUrl, transformUrl } = media.store.get();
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
  type: editor.plugin(plugin).schema.type,
  url: 'https://platejs.org/',
});

// The completion has already removed the query, so the media replaces the
// paragraph it leaves empty.
const openMediaUrl = (editor: Editor, plugin: MediaUrlTarget) => {
  const mediaUrl = editor.plugin(MediaUrlPlugin);

  if (!mediaUrl.installed || editor.state.readOnly) return;

  openMediaUrlDialog(editor, plugin, { replaceEmpty: true, select: true });
};

const builtInImageItem = (): Item => {
  const item: Item = {
    block: (editor) =>
      acceptsUpload(editor, 'image')
        ? undefined
        : mediaUrlBlock(editor, BaseImagePlugin),
    focusEditor: false,
    icon: <ImageIcon />,
    isAvailable: (editor) =>
      editor.plugin(BaseImagePlugin).installed &&
      (acceptsUpload(editor, 'image') ||
        editor.plugin(SlashPlugin).installed ||
        editor.plugin(MediaUrlPlugin).installed),
    keywords: ['img', 'picture', 'photo'],
    label: 'Image',
    onClick: (editor) => {
      if (!acceptsUpload(editor, 'image')) {
        const slash = editor.plugin(SlashPlugin);

        if (slash.installed) {
          openSlashImageFallback(editor, { replaceEmpty: true });
        } else {
          openMediaUrl(editor, BaseImagePlugin);
        }
      } else if (!editor.state.readOnly) {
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
    type: (editor) => editor.plugin(BaseUploadPlugin).schema.type,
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
  plugin:
    | typeof BaseAudioPlugin
    | typeof BaseFilePlugin
    | typeof BaseImagePlugin
    | typeof BaseVideoPlugin;
}): Item =>
  withProbe(
    {
      block: (editor) =>
        acceptsUpload(editor, kind) ? undefined : mediaUrlBlock(editor, plugin),
      focusEditor: false,
      icon,
      isAvailable: (editor) =>
        editor.plugin(plugin).installed &&
        (acceptsUpload(editor, kind) ||
          editor.plugin(MediaUrlPlugin).installed),
      keywords,
      label,
      onClick: (editor) => {
        if (!acceptsUpload(editor, kind)) {
          openMediaUrl(editor, plugin);
        } else if (!editor.state.readOnly) {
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
      type: (editor) => editor.plugin(BaseUploadPlugin).schema.type,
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

const isTitle = (editor: Editor, tx: CanTransaction) => {
  const summary = editor.plugin(BaseDetailsSummaryPlugin);

  return summary.installed && nodesBlock(tx)?.[0].type === summary.schema.type;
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
) =>
  isTitle(editor, tx)
    ? headingSetLevel(tx, level)
    : headingUpsert(tx, { level }, { select: true });

const hasToggleHeading = (editor: Editor, level: SlashHeadingLevel) =>
  editor.plugin(BaseDetailsPlugin).installed &&
  editor.plugin(BaseDetailsSummaryPlugin).installed &&
  hasHeadingLevel(editor, level);

const summaryLevelAtSelection = (editor: Editor) => {
  const summary = editor.plugin(BaseDetailsSummaryPlugin);
  const block = selectionGet(editor) ? nodesBlock(editor) : undefined;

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
  const block = nodesBlock(tx);

  if (block?.[0].type === summaryType) {
    if (block[0].level === level) return false;

    nodesSet(tx, { level }, { at: block[1] });

    return true;
  }

  const before = tx.selection();
  // Wrapping selected blocks puts the details block where the first one was.
  const firstSelectedPath =
    before && isNodeSelection(before)
      ? [...before.paths].sort(pathCompare)[0]
      : undefined;
  const applied =
    mode === 'insert'
      ? detailsUpsert(tx, {}, { select: true })
      : detailsWrap(tx);

  if (!applied) return false;

  const detailsType = editor.plugin(BaseDetailsPlugin).schema.type;
  const after = tx.selection();
  const detailsPath = firstSelectedPath
    ? isElementType(nodesGet(tx, firstSelectedPath)?.[0], detailsType)
      ? firstSelectedPath
      : undefined
    : after && !isNodeSelection(after)
      ? nodesAbove(tx, {
          at: rangeStart(after),
          type: BaseDetailsPlugin,
        })?.[1]
      : undefined;

  if (!detailsPath) return false;

  const summaryPath: Path = [...detailsPath, 0];

  if (!isElementType(nodesGet(tx, summaryPath)?.[0], summaryType)) {
    return false;
  }

  nodesSet(tx, { level }, { at: summaryPath });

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
      type: (editor) => editor.plugin(BaseHeadingPlugin).schema.type,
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
      type: (editor) => editor.plugin(BaseDetailsPlugin).schema.type,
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
      type: (editor) => editor.plugin(BaseDetailsPlugin).schema.type,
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
            !editor.plugin(BaseCodeBlockPlugin).installed ||
            !nodesSome(editor, { type: BaseCodeBlockPlugin }))
        ),
      keywords: ['convert', ...keywords],
      label: `${TURN_INTO_PREFIX}${target}`,
      onSelect: (editor, tx) =>
        applyLeafFormat(tx, format, editor.plugin(BaseListPlugin).installed),
    },
    format === 'text'
      ? {
          kind: 'turn-into',
          summarySafe: true,
          type: (editor) => editor.plugin(BaseParagraphPlugin).schema.type,
        }
      : format.startsWith('heading-')
        ? {
            kind: 'turn-into',
            summarySafe: true,
            type: (editor) => editor.plugin(BaseHeadingPlugin).schema.type,
          }
        : { kind: 'turn-into-list' }
  );

const turnIntoColumnsItem = (columns: 2 | 3): Item =>
  withProbe(
    {
      icon: columns === 2 ? <Columns2Icon /> : <Columns3Icon />,
      isAvailable: (editor) =>
        editor.plugin(BaseColumnGroupPlugin).installed &&
        !nodesAbove(editor, { type: BaseColumnItemPlugin }),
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
      type: (editor) => editor.plugin(BaseColumnGroupPlugin).schema.type,
    }
  );

const isFieldInsertAvailable = (editor: Editor) => {
  const fields = editor.plugin(BaseFieldPlugin);

  return fields.installed && fields.store.get('fillRole') == null;
};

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
      type: (editor) => editor.plugin(BaseFieldPlugin).schema.type,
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
  tx: CanTransaction,
  key: 'backgroundColor' | 'color',
  value?: string
) => {
  const entry = nodesBlock(tx);

  if (!entry) return false;

  const [, blockPath] = entry;
  const savedSelection = tx.selection();
  const hasText = textString(tx, blockPath).length > 0;

  if (hasText) {
    const blockRange = rangesGet(tx, blockPath);

    if (blockRange) {
      selectionSet(tx, blockRange);
      if (value) {
        marksAdd(tx, key, value);
      } else {
        marksRemove(tx, key);
      }
      if (savedSelection) {
        selectionSet(tx, savedSelection);
      }
    }
  }

  if (value) {
    marksAdd(tx, key, value);
  } else {
    marksRemove(tx, key);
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
      isAvailable: (editor) => editor.plugin(BaseFontColorPlugin).installed,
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
        isAvailable: (editor) => editor.plugin(BaseFontColorPlugin).installed,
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
      isAvailable: (editor) =>
        editor.plugin(BaseFontBackgroundColorPlugin).installed,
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
        isAvailable: (editor) =>
          editor.plugin(BaseFontBackgroundColorPlugin).installed,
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
  const plugin = editor.plugin(
    isText ? BaseFontColorPlugin : BaseFontBackgroundColorPlugin
  );

  if (
    !plugin.installed ||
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
        isAvailable: (editor) => editor.plugin(AIPlugin).installed,
        keywords: ['ask', 'assistant'],
        label: 'AI',
        onClick: (editor) => {
          const ai = editor.plugin(AIPlugin);

          if (!ai.installed || editor.state.readOnly) return;

          aiShow(editor);
        },
      },
      withProbe(
        {
          icon: <Table />,
          isAvailable: (editor) => editor.plugin(BaseTablePlugin).installed,
          keywords: ['grid'],
          label: 'Table',
          onSelect: (_editor, tx) =>
            tableUpsert(tx, { header: true }, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => editor.plugin(BaseTablePlugin).schema.type,
        }
      ),
      withProbe(
        {
          icon: <LightbulbIcon />,
          isAvailable: (editor) => editor.plugin(BaseCalloutPlugin).installed,
          keywords: ['note', 'info', 'alert', 'tip'],
          label: 'Callout',
          onSelect: (_editor, tx) => calloutUpsert(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => editor.plugin(BaseCalloutPlugin).schema.type,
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
          isAvailable: (editor) => editor.plugin(BaseParagraphPlugin).installed,
          keywords: ['paragraph'],
          label: 'Text',
          onSelect: (editor, tx) =>
            isTitle(editor, tx)
              ? blocksReset(tx, { unset: ['level'] })
              : paragraphUpsert(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          summarySafe: true,
          type: (editor) => editor.plugin(BaseParagraphPlugin).schema.type,
        }
      ),
      headingItem(1, ['title']),
      headingItem(2, ['subtitle']),
      headingItem(3, ['subtitle']),
      withProbe(
        {
          icon: <ListIcon className="[&:dir(rtl)]:-scale-x-100" />,
          isAvailable: (editor) => editor.plugin(BaseListPlugin).installed,
          keywords: ['unordered', 'ul', '-'],
          label: 'Bulleted list',
          shortcut: '-',
          onSelect: (_editor, tx) =>
            listUpsert(tx, { type: 'bulleted' }, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) =>
            editor.plugin(BaseParagraphPlugin).installed
              ? editor.plugin(BaseParagraphPlugin).schema.type
              : 'paragraph',
        }
      ),
      withProbe(
        {
          icon: <ListOrdered />,
          isAvailable: (editor) => editor.plugin(BaseListPlugin).installed,
          keywords: ['ordered', 'ol', '1'],
          label: 'Numbered list',
          shortcut: '1.',
          onSelect: (_editor, tx) =>
            listUpsert(tx, { type: 'numbered' }, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) =>
            editor.plugin(BaseParagraphPlugin).installed
              ? editor.plugin(BaseParagraphPlugin).schema.type
              : 'paragraph',
        }
      ),
      withProbe(
        {
          icon: <Square />,
          isAvailable: (editor) => editor.plugin(BaseListPlugin).installed,
          keywords: ['checklist', 'task', 'checkbox', 'todo', '[]'],
          label: 'To-do list',
          shortcut: '[]',
          onSelect: (_editor, tx) =>
            listUpsert(tx, { type: 'task' }, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) =>
            editor.plugin(BaseParagraphPlugin).installed
              ? editor.plugin(BaseParagraphPlugin).schema.type
              : 'paragraph',
        }
      ),
      withProbe(
        {
          icon: <ChevronRightIcon className="[&:dir(rtl)]:rotate-180" />,
          isAvailable: (editor) => editor.plugin(BaseDetailsPlugin).installed,
          keywords: ['toggle', 'collapsible', 'expandable', 'accordion'],
          label: 'Details',
          onSelect: (_editor, tx) => detailsUpsert(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => editor.plugin(BaseDetailsPlugin).schema.type,
        }
      ),
      withProbe(
        {
          icon: <Code2 />,
          isAvailable: (editor) => editor.plugin(BaseCodeBlockPlugin).installed,
          keywords: ['codeblock', '```'],
          label: 'Code block',
          shortcut: '```',
          onSelect: (_editor, tx) => codeBlockUpsert(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => editor.plugin(BaseCodeBlockPlugin).schema.type,
        }
      ),
      withProbe(
        {
          icon: <Quote />,
          isAvailable: (editor) =>
            editor.plugin(BaseBlockquotePlugin).installed,
          keywords: ['citation', 'blockquote', 'quote', '>'],
          label: 'Blockquote',
          shortcut: '>',
          onSelect: (_editor, tx) => blockquoteUpsert(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => editor.plugin(BaseBlockquotePlugin).schema.type,
        }
      ),
      withProbe(
        {
          icon: <MinusIcon />,
          isAvailable: (editor) =>
            editor.plugin(BaseHorizontalRulePlugin).installed,
          keywords: ['hr', 'horizontal rule', 'line', 'separator', '---'],
          label: 'Divider',
          shortcut: '---',
          onSelect: (_editor, tx) =>
            horizontalRuleUpsert(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => editor.plugin(BaseHorizontalRulePlugin).schema.type,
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
      withProbe(
        {
          focusEditor: false,
          icon: <BookmarkIcon />,
          isAvailable: (editor) =>
            Boolean(editor.state.schema.element(WEB_BOOKMARK_TYPE)),
          keywords: ['bookmark', 'web', 'link', 'card', 'preview', 'url'],
          label: 'Web bookmark',
          onSelect: (_editor, tx) => {
            const block = nodesBlock(tx);

            if (!block) return false;

            return (
              blocksInsert(
                tx,
                { children: [{ text: '' }], type: WEB_BOOKMARK_TYPE },
                { after: block[1], replaceEmpty: true, select: true }
              ) !== undefined
            );
          },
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
          isAvailable: (editor) => editor.plugin(BaseTocPlugin).installed,
          keywords: ['toc'],
          label: 'Table of contents',
          onSelect: (_editor, tx) => tocUpsert(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => editor.plugin(BaseTocPlugin).schema.type,
        }
      ),
      withProbe(
        {
          icon: <ChevronsRightIcon />,
          isAvailable: (editor) =>
            Boolean(editor.state.schema.element(BREADCRUMB_BLOCK_TYPE)),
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
            if (
              nodesSome(tx, {
                at: [],
                match: (node) => isElementType(node, BREADCRUMB_BLOCK_TYPE),
              })
            ) {
              return;
            }
            const block = nodesBlock(tx);

            if (!block) return;

            blocksInsert(
              tx,
              { children: [{ text: '' }], type: BREADCRUMB_BLOCK_TYPE },
              { after: block[1], replaceEmpty: true, select: true }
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
            Boolean(editor.state.schema.element(INLINE_TAB_GROUP_TYPE)) &&
            !nodesAbove(editor, { type: INLINE_TAB_ITEM_TYPE }),
          keywords: ['tabs', 'tabbed', 'segmented'],
          label: 'Inline tabs',
          onSelect: (editor, tx) => {
            const block = nodesBlock(tx);

            if (
              !block ||
              nodesAbove(tx, { at: block[1], type: INLINE_TAB_ITEM_TYPE })
            ) {
              return false;
            }

            const paragraphType =
              editor.plugin(BaseParagraphPlugin).schema.type;

            return (
              blocksInsert(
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
                { after: block[1], replaceEmpty: true, select: true }
              ) !== undefined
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
            editor.plugin(BaseAiBlockPlugin).installed &&
            !nodesAbove(editor, { type: BaseAiBlockPlugin }),
          keywords: ['ai', 'ai block', 'prompt', 'refresh', 'summary'],
          label: 'AI block',
          onSelect: (_editor, tx) => insertAiBlock(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => editor.plugin(BaseAiBlockPlugin).schema.type,
        }
      ),
      withProbe(
        {
          focusEditor: false,
          icon: <RadicalIcon />,
          isAvailable: (editor) => editor.plugin(BaseEquationPlugin).installed,
          keywords: ['math', 'latex', 'katex', 'formula', '$$'],
          label: 'Equation',
          onSelect: (_editor, tx) => equationUpsert(tx, {}, { select: true }),
        },
        {
          kind: 'insert',
          type: (editor) => editor.plugin(BaseEquationPlugin).schema.type,
        }
      ),
      withProbe(
        {
          icon: <PenToolIcon />,
          isAvailable: (editor) => editor.plugin(BaseBoardPlugin).installed,
          keywords: ['draw', 'diagram', 'sketch', 'whiteboard', 'canvas'],
          label: 'Board',
          onSelect: (_editor, tx) =>
            boardInsert(tx, {}, { select: true }) !== undefined,
        },
        {
          kind: 'insert',
          type: (editor) => editor.plugin(BaseBoardPlugin).schema.type,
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
          isAvailable: (editor) => editor.plugin(BaseDatePlugin).installed,
          keywords: ['time'],
          label: 'Date',
          onSelect: (_editor, tx) => dateInsert(tx, {}, { select: true }),
        },
        {
          kind: 'inline',
          type: (editor) => editor.plugin(BaseDatePlugin).schema.type,
        }
      ),
      withProbe(
        {
          icon: <SuperscriptIcon />,
          isAvailable: (editor) => editor.plugin(BaseFootnotePlugin).installed,
          keywords: ['citation', 'fn', 'footnote', '[^]'],
          label: 'Footnote',
          onSelect: (_editor, tx) => footnoteInsert(tx),
        },
        {
          kind: 'inline',
          type: (editor) => editor.plugin(BaseFootnotePlugin).schema.type,
        }
      ),
      withProbe(
        {
          focusEditor: false,
          icon: <RadicalIcon />,
          isAvailable: (editor) =>
            editor.plugin(BaseInlineEquationPlugin).installed,
          keywords: ['math', 'latex', 'katex', 'formula', '$'],
          label: 'Inline Equation',
          onSelect: (_editor, tx) =>
            inlineEquationInsert(tx, {}, { select: true }),
        },
        {
          kind: 'inline',
          type: (editor) => editor.plugin(BaseInlineEquationPlugin).schema.type,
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
        isInstalled: (editor) => editor.plugin(BaseParagraphPlugin).installed,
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
        isInstalled: (editor) => editor.plugin(BaseListPlugin).installed,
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
        isInstalled: (editor) => editor.plugin(BaseListPlugin).installed,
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
        isInstalled: (editor) => editor.plugin(BaseListPlugin).installed,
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
            editor.plugin(BaseDetailsPlugin).installed &&
            !nodesAbove(editor, { type: BaseDetailsPlugin }),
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
          type: (editor) => editor.plugin(BaseDetailsPlugin).schema.type,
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
            editor.plugin(BaseCodeBlockPlugin).installed &&
            !nodesSome(editor, { type: BaseCodeBlockPlugin }),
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
          type: (editor) => editor.plugin(BaseCodeBlockPlugin).schema.type,
        }
      ),
      withProbe(
        {
          icon: <Quote />,
          isAvailable: (editor) =>
            editor.plugin(BaseBlockquotePlugin).installed &&
            !nodesAbove(editor, { type: BaseBlockquotePlugin }),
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

            if (toggled && editor.plugin(BaseListPlugin).installed) {
              listClear(tx);
            }

            return toggled;
          },
        },
        {
          kind: 'turn-into',
          type: (editor) => editor.plugin(BaseBlockquotePlugin).schema.type,
        }
      ),
      withProbe(
        {
          icon: <LightbulbIcon />,
          isAvailable: (editor) =>
            editor.plugin(BaseCalloutPlugin).installed &&
            !nodesAbove(editor, { type: BaseCalloutPlugin }),
          keywords: ['convert', 'turn callout', 'turncallout', 'turn note'],
          label: `${TURN_INTO_PREFIX}Callout`,
          onSelect: (_editor, tx) => calloutToggle(tx),
        },
        {
          kind: 'turn-into',
          type: (editor) => editor.plugin(BaseCalloutPlugin).schema.type,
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
            const entry = nodesBlock(tx);

            if (!entry) return false;

            blocksDuplicate(tx, { at: entry[1], select: true });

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
            const entry = nodesBlock(tx);

            if (!entry) return false;

            nodesRemove(tx, { at: entry[1] });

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

export const isNotInCode = (editor: Editor) => {
  const codeBlock = editor.plugin(BaseCodeBlockPlugin);
  const code = editor.plugin(BaseCodePlugin);

  return (
    (!codeBlock.installed ||
      !nodesSome(editor, { type: BaseCodeBlockPlugin })) &&
    (!code.installed || !codeIsActive(editor))
  );
};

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

  const marks = marksGet(editor);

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

const isBlockEmptyAfterDelete = (
  editor: Editor,
  block: ElementNode,
  blockPath: Path,
  matchRange?: Range | null
) => {
  if (block.children.some((child) => isElementNode(child))) {
    return false;
  }

  const blockTextLength = textString(editor, blockPath).length;

  if (blockTextLength === 0) return true;
  if (!matchRange) return false;

  const matchTextLength = textString(editor, matchRange).length;

  return blockTextLength <= matchTextLength;
};

const computeRefusedSlashLabels = (
  allGroups: readonly Group[],
  editor: Editor,
  matchRange?: Range | null
) => {
  const selection = selectionGet(editor);
  const entry = selection ? nodesBlock(editor) : undefined;
  const { readOnly } = editor.state;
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
  const blockWritable =
    !entry ||
    Boolean(matchRange) ||
    !selection ||
    editor.can((tx) => {
      if (!isNodeSelection(selection)) {
        textInsert(tx, ' ', { at: rangeStart(selection) });
      } else {
        nodesRemove(tx, { at: entry[1] });
      }
    });

  if (entry && !blockWritable) {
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

  const root = selection ? selectionRoot(selection) : undefined;
  const blockNode = entry?.[0];
  const blockPath = entry?.[1];
  const nextPath = blockPath ? pathNext(blockPath) : undefined;
  const summaryPlugin = editor.plugin(BaseDetailsSummaryPlugin);
  const inSummary = Boolean(
    blockNode &&
    summaryPlugin.installed &&
    blockNode.type === summaryPlugin.schema.type
  );
  const emptyAfterDelete =
    blockNode && blockPath
      ? isBlockEmptyAfterDelete(editor, blockNode, blockPath, matchRange)
      : false;
  const placeCache = new Map<string, boolean>();
  const canPlaceType = (type: string, mode: 'after' | 'replace') => {
    if (!blockPath || !nextPath) return false;

    const cacheKey = `${mode}:${type}`;
    const cached = placeCache.get(cacheKey);

    if (cached !== undefined) return cached;

    const allowed = schemaCanPlace(
      editor,
      [{ children: [{ text: '' }], type }],
      {
        at: mode === 'replace' ? blockPath : nextPath,
        replace: mode === 'replace',
        ...(root ? { root } : {}),
      }
    );

    placeCache.set(cacheKey, allowed);

    return allowed;
  };
  let canResetToList: boolean | undefined;
  const checkTurnIntoList = () => {
    if (canResetToList !== undefined) return canResetToList;
    if (!blockPath) {
      canResetToList = false;

      return false;
    }

    const paragraphType = editor.plugin(BaseParagraphPlugin).installed
      ? editor.plugin(BaseParagraphPlugin).schema.type
      : 'paragraph';

    canResetToList =
      canPlaceType(paragraphType, 'replace') &&
      editor.state.schema.createDefaultChild({
        at: blockPath,
        ...(root ? { root } : {}),
      }) !== null;

    return canResetToList;
  };
  let canDuplicate: boolean | undefined;
  let canDelete: boolean | undefined;

  for (const { items } of allGroups) {
    for (const item of items) {
      if (!(item.isAvailable?.(editor) ?? true)) continue;

      const { block, canRun, label, onSelect } = item;
      const placeholder = block?.(editor);

      if (placeholder) {
        if (!blockNode) {
          refused.add(label);
        } else if (editor.state.schema.isInline(placeholder)) {
          if (
            !editor.state.schema.allowsElementType(
              blockNode.type,
              placeholder.type
            )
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

        if (!blockNode || !blockPath || !nextPath) {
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
          allowed = editor.state.schema.allowsElementType(
            blockNode.type,
            probe.type(editor)
          );
        } else if (probe.kind === 'mark') {
          const codeBlock = editor.plugin(BaseCodeBlockPlugin);
          const plugin =
            probe.key === 'color'
              ? BaseFontColorPlugin
              : BaseFontBackgroundColorPlugin;

          allowed =
            editor.plugin(plugin).installed &&
            !editor.state.schema.isVoid(blockNode) &&
            (!codeBlock.installed ||
              (blockNode.type !== codeBlock.schema.type &&
                !nodesSome(editor, { type: BaseCodeBlockPlugin })));
        } else if (probe.kind === 'duplicate') {
          canDuplicate ??= inSummary
            ? true
            : schemaCanPlace(editor, [blockNode], {
                at: nextPath,
                replace: false,
                ...(root ? { root } : {}),
              });
          allowed = canDuplicate;
        } else if (probe.kind === 'delete') {
          canDelete ??=
            inSummary ||
            blockPath.length === 1 ||
            schemaCanPlace(editor, [], {
              at: blockPath,
              replace: true,
              ...(root ? { root } : {}),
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
  refused: ReadonlySet<string>,
  _uploadRules: unknown,
  _hasUploadHandler = false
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

  return getAvailableGroups(allGroups, editor, refused, null);
}

type PendingSlashCommand = {
  anchor: Anchor<Range>;
  anchorRect: DOMRect;
  inlineArg: string;
  item: SlashMenuItem;
};

type SlashImageFallbackRequest = {
  host: HTMLElement | null;
  queryAnchor: Anchor<Range> | null;
  replaceEmpty: boolean;
  selectionAnchor: Anchor<Range> | null;
};

type SlashImageFallbackOptions = {
  queryRange?: Range | null;
  replaceEmpty?: boolean;
};

const captureSelectionAnchor = (editor: Editor): Anchor<Range> | null => {
  const selection = selectionGet(editor);

  return selection
    ? editor.anchor(selection, { association: 'inward', deletion: 'nearest' })
    : null;
};

const releaseImageFallbackAnchors = (
  request: SlashImageFallbackRequest | null | undefined
) => {
  request?.queryAnchor?.release();
  request?.selectionAnchor?.release();
};

const insertImageFallback = (
  editor: Editor,
  request: SlashImageFallbackRequest,
  rawUrl: string
): boolean => {
  if (editor.state.readOnly || !editor.plugin(BaseImagePlugin).installed) {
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
    editor.update({ history: 'new-batch' }, (tx) => {
      if (request.queryAnchor) {
        const queryRange = request.queryAnchor.resolve(editor);

        if (queryRange) {
          textDelete(tx, { at: queryRange });
          selectionSet(tx, rangeStart(queryRange));
        }
      } else if (request.selectionAnchor) {
        const selectionRange = request.selectionAnchor.resolve(editor);

        if (selectionRange) {
          selectionSet(tx, selectionRange);
        }
      }

      const hasSelection = Boolean(tx.selection());
      const insertOptions = hasSelection
        ? request.replaceEmpty
          ? { replaceEmpty: true as const, select: true as const }
          : { select: true as const }
        : { at: [tx.children().length], select: true as const };

      const inserted =
        resolved.kind === 'normalized'
          ? imageInsert(tx, { url: rawUrl.trim() }, insertOptions)
          : blocksInsert(
              tx,
              {
                children: [{ text: '' }],
                type: editor.plugin(BaseImagePlugin).schema.type,
                url: resolved.url,
              },
              insertOptions
            ) !== undefined;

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
        resolveRangeRect(editor, matchRange) ??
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
            if (range && !editor.state.readOnly) {
              try {
                editor.update({ history: 'new-batch' }, (tx) => {
                  textDelete(tx, { at: range });
                  selectionSet(tx, rangeStart(range));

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

      <SlashImageFallbackDialog editableRef={editableRef} />
    </>
  );
}

function SlashImageFallbackDialog({ editableRef }: EditableSiblingProps) {
  const editor = useEditor();
  const open = useViewStore(
    SlashPlugin,
    (state) =>
      state.imageFallback?.host != null &&
      editableRef.current === state.imageFallback.host
  );
  const restoreFocusRef = React.useRef(false);

  React.useEffect(() => {
    const mounted = editableRef.current;

    return () => {
      const current = editor.plugin(SlashPlugin);

      if (
        mounted !== null &&
        current.installed &&
        current.viewStore.get('imageFallback')?.host === mounted
      ) {
        closeSlashImageFallback(editor);
      }
    };
  }, [editableRef, editor]);

  const handleOpenChange = (value: boolean) => {
    restoreFocusRef.current = !value;
    if (!value) closeSlashImageFallback(editor);
  };

  const restoreEditorFocus = React.useCallback(() => {
    if (!restoreFocusRef.current) return;

    queueMicrotask(() => {
      if (!restoreFocusRef.current) return;

      restoreFocusRef.current = false;

      if (!editor.state.readOnly) plateFocusEditor(editor);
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

      const domPoint = resolveDOMPoint(editor, range.anchor) as
        | readonly [Node, number]
        | { readonly node: Node; readonly offset: number }
        | null;
      const anchorNode = domPoint
        ? 'node' in domPoint
          ? domPoint.node
          : domPoint[0]
        : undefined;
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
  }, [editableRef, editor, empty, range]);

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
    matchRange: Range,
    inlineArg: string
  ) => void;
}) {
  const uploadRules = usePluginStore(BaseUploadPlugin, 'rules');
  const hasUploadHandler = usePluginStore(
    BaseUploadPlugin,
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
    matchRange: Range,
    inlineArg: string
  ) => void;
  uploadRules: unknown;
}) {
  const editor = useEditor();
  const modelEditor = useModelEditor();
  const query = useInlineComboboxQuery();
  const match = useInlineComboboxMatch();
  const dismiss = useInlineComboboxDismiss();
  const appItems = usePluginStore(SlashPlugin, 'items');
  const allGroups = React.useMemo(() => mergeGroups(appItems), [appItems]);
  const initialMatchRange = match?.range ?? null;
  const initialMatchRangeRef = React.useRef<Range | null>(initialMatchRange);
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
    () =>
      getAvailableGroups(
        allGroups,
        editor,
        refused,
        uploadRules,
        hasUploadHandler
      ),
    [allGroups, editor, hasUploadHandler, refused, uploadRules]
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
    !acceptsUpload(editor, 'image') && editor.plugin(SlashPlugin).installed;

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
  const portal = editor.plugin(SlashPlugin);
  if (!portal.installed) return;
  releaseImageFallbackAnchors(portal.viewStore.get('imageFallback'));
  portal.viewStore.set({ imageFallback: null });
}

/** Opens the slash image fallback dialog in `editor`'s active view. */
export function openSlashImageFallback(
  editor: Editor,
  options: SlashImageFallbackOptions = {}
): boolean {
  if (editor.state.readOnly || !editor.plugin(BaseImagePlugin).installed) {
    return false;
  }
  const portal = editor.plugin(SlashPlugin);
  if (!portal.installed) return false;

  closeSlashImageFallback(editor);
  const queryAnchor = options.queryRange
    ? editor.anchor(options.queryRange, { deletion: 'drop' })
    : null;

  portal.viewStore.set({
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
  const portal = editor.plugin(SlashPlugin);
  if (!portal.installed) return false;
  const request = portal.viewStore.get('imageFallback');

  if (!request || !insertImageFallback(editor, request, rawUrl)) {
    return false;
  }

  closeSlashImageFallback(editor);

  return true;
}

export const SlashPlugin = definePlugin('slashCommand', {
  editOnly: true,
  initialState: (): { items: readonly SlashItem[] } => ({
    items: [],
  }),
  initialViewState: (): {
    imageFallback: SlashImageFallbackRequest | null;
  } => ({
    imageFallback: null,
  }),
  slots: { afterEditable: SlashCombobox },
}).extend(({ editor }) => ({
  commands: ({ around }) => [
    around(editorCommands.insertText, ({ input, next, state }) => {
      if (input.text !== '/') return next();

      const selection = selectionGet(state);

      if (!selection || !rangeIsCollapsed(selection)) {
        return next();
      }

      const at = input.options?.at;

      if (
        at !== undefined &&
        !(
          (isRange(at) && rangeEquals(at, selection)) ||
          (isPoint(at) && pointEquals(at, selection.anchor))
        )
      ) {
        return next();
      }
      if (
        editor.plugin(BaseCodeBlockPlugin).installed &&
        nodesSome(state, { at: selection, type: BaseCodeBlockPlugin })
      ) {
        return next();
      }

      const block = nodesBlock(state, { at: selection });

      if (!block) return next();

      const [blockNode, blockPath] = block;

      // Clear lingering formatting marks (for example after Cmd+A + Backspace)
      // when `/` starts an empty block, while keeping non-empty prose like
      // `**and/**` formatted and closed.
      if (
        textString(state, blockPath) !== '' ||
        !blockNode.children.every((child) => isTextNode(child))
      ) {
        return next();
      }

      const marks = marksGet(state);
      const activeMarks = marks
        ? FORMATTING_MARKS.filter((key) => Boolean(marks[key]))
        : [];

      if (activeMarks.length === 0) return next();

      const prefix = state.transaction((tx) => {
        for (const key of activeMarks) {
          marksRemove(tx, key);
        }
      });

      return next.after(prefix, input);
    }),
  ],
}));

export const SlashKit = [SlashPlugin];
