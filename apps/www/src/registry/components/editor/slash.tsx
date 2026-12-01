'use client';

import {
  AudioLinesIcon,
  CalendarIcon,
  ChevronRightIcon,
  Code2,
  Columns2Icon,
  Columns3Icon,
  FileUpIcon,
  FilmIcon,
  FrameIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  ImageIcon,
  LightbulbIcon,
  ListIcon,
  ListOrdered,
  MinusIcon,
  PenToolIcon,
  PilcrowIcon,
  Quote,
  RadicalIcon,
  SparklesIcon,
  Square,
  SuperscriptIcon,
  Table,
  TableOfContentsIcon,
} from 'lucide-react';
import {
  BaseBlockquotePlugin,
  BaseCodeBlockPlugin,
  BaseCodePlugin,
  BaseHeadingPlugin,
  BaseHorizontalRulePlugin,
  BaseListPlugin,
  BaseParagraphPlugin,
  type Element as PlateElement,
  type PluginTransaction,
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

import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxGroupLabel,
  InlineComboboxItem,
  rankOptions,
  useInlineComboboxQuery,
} from './inline-combobox';
import { MediaUrlPlugin, type MediaUrlTarget } from './media-url-dialog';

type CanTransaction = Omit<PluginTransaction, 'dom' | 'history' | 'plugins'>;

type Item = {
  icon: React.ReactNode;
  label: string;
  /**
   * The block an `onClick` insert places later, such as media a URL dialog
   * asks for. The menu dry-runs it to disable the item.
   */
  block?: (editor: Editor) => PlateElement | undefined;
  description?: string;
  focusEditor?: boolean;
  isAvailable?: (editor: Editor) => boolean;
  keywords?: readonly string[];
  shortcut?: string;
  onClick?: (editor: Editor) => void;
  onSelect?: (editor: Editor, tx: CanTransaction) => boolean | void;
};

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

type Group = {
  group: string;
  items: readonly Item[];
};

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

const upsertHeading = (
  editor: Editor,
  tx: CanTransaction,
  level: 1 | 2 | 3
) => {
  const heading = tx.plugin(BaseHeadingPlugin);

  return isTitle(editor, tx)
    ? heading.setLevel(level)
    : heading.upsert({ level }, { select: true });
};

const groups: Group[] = [
  {
    group: 'AI',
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
    ],
  },
  {
    group: 'Basic blocks',
    items: [
      {
        icon: <PilcrowIcon />,
        isAvailable: (editor) => editor.plugin(BaseParagraphPlugin).installed,
        keywords: ['paragraph'],
        label: 'Text',
        onSelect: (editor, tx) =>
          isTitle(editor, tx)
            ? tx.blocks.reset({ unset: ['level'] })
            : tx.plugin(BaseParagraphPlugin).upsert({}, { select: true }),
      },
      {
        icon: <Heading1Icon />,
        isAvailable: (editor) => editor.plugin(BaseHeadingPlugin).installed,
        keywords: ['title', 'h1'],
        label: 'Heading 1',
        shortcut: '#',
        onSelect: (editor, tx) => upsertHeading(editor, tx, 1),
      },
      {
        icon: <Heading2Icon />,
        isAvailable: (editor) => editor.plugin(BaseHeadingPlugin).installed,
        keywords: ['subtitle', 'h2'],
        label: 'Heading 2',
        shortcut: '##',
        onSelect: (editor, tx) => upsertHeading(editor, tx, 2),
      },
      {
        icon: <Heading3Icon />,
        isAvailable: (editor) => editor.plugin(BaseHeadingPlugin).installed,
        keywords: ['subtitle', 'h3'],
        label: 'Heading 3',
        shortcut: '###',
        onSelect: (editor, tx) => upsertHeading(editor, tx, 3),
      },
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
        icon: <Table />,
        isAvailable: (editor) => editor.plugin(BaseTablePlugin).installed,
        keywords: ['grid'],
        label: 'Table',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseTablePlugin).upsert({ header: true }, { select: true }),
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
      columnsItem(2),
      columnsItem(3),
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
];

const isNotInCode = (editor: Editor) => {
  const codeBlock = editor.plugin(BaseCodeBlockPlugin);
  const code = editor.plugin(BaseCodePlugin);

  return (
    (!codeBlock.installed ||
      !editor.read.nodes.some({ type: BaseCodeBlockPlugin })) &&
    (!code.installed || !code.read.isActive())
  );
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

export function SlashCombobox({ editableRef }: EditableSiblingProps) {
  return (
    <InlineCombobox
      editableRef={editableRef}
      trigger="/"
      triggerQuery={isNotInCode}
    >
      <SlashComboboxContent />
    </InlineCombobox>
  );
}

function SlashComboboxContent() {
  const editor = useEditor();

  if (editor.plugin(BaseUploadPlugin).installed) {
    return <UploadAwareSlashComboboxContent />;
  }

  return <SlashComboboxContentView uploadRules={null} />;
}

function UploadAwareSlashComboboxContent() {
  const uploadRules = usePluginStore(BaseUploadPlugin, 'rules');

  return <SlashComboboxContentView uploadRules={uploadRules} />;
}

function SlashComboboxContentView({ uploadRules }: { uploadRules: unknown }) {
  const editor = useEditor();
  const query = useInlineComboboxQuery();
  const appItems = usePluginStore(SlashPlugin, 'items');
  const allGroups = mergeGroups(appItems);
  // This content mounts when the menu opens, so each item's insert is dry-run
  // once per open rather than on every query keystroke. A lock, the schema,
  // read-only or Suggesting can refuse it.
  const [refused] = React.useState(() => {
    const entry = editor.read.selection()
      ? editor.read.nodes.block()
      : undefined;

    return new Set(
      allGroups.flatMap(({ items }) =>
        items.flatMap(({ block, isAvailable, label, onSelect }) => {
          if (!(isAvailable?.(editor) ?? true)) return [];
          if (onSelect && !editor.can((tx) => onSelect(editor, tx))) {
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
        })
      )
    );
  });
  const availableGroups = getAvailableGroups(
    allGroups,
    editor,
    refused,
    uploadRules
  );
  const rankedAcrossGroups = rankOptions(
    availableGroups.flatMap(({ group, items }) =>
      items.map((item) => ({ ...item, group }))
    ),
    query
  );
  const sections = query.trim()
    ? [{ group: undefined, items: rankedAcrossGroups }]
    : availableGroups;

  return (
    <InlineComboboxContent>
      <InlineComboboxEmpty>No results</InlineComboboxEmpty>

      {sections.map(({ group, items }) => (
        <InlineComboboxGroup key={group ?? 'results'}>
          {group ? (
            <InlineComboboxGroupLabel>{group}</InlineComboboxGroupLabel>
          ) : null}

          {items.map(
            ({
              description,
              focusEditor,
              icon,
              label,
              onClick,
              onSelect,
              shortcut,
            }) => (
              <InlineComboboxItem
                key={label}
                className={
                  description
                    ? 'group/slash-item h-auto py-1.5'
                    : 'group/slash-item'
                }
                onClick={() => {
                  onClick?.(editor);
                }}
                onSelect={(tx) => onSelect?.(editor, tx)}
                focusEditor={focusEditor}
              >
                <div className="me-2 shrink-0 text-muted-foreground">
                  {icon}
                </div>
                {description ? (
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{label}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {description}
                    </div>
                  </div>
                ) : (
                  <span className="truncate">{label}</span>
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
            )
          )}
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
