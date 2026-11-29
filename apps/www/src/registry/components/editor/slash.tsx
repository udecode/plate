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
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  ImageIcon,
  LightbulbIcon,
  ListIcon,
  ListOrdered,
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
  BaseHeadingPlugin,
  BaseListPlugin,
  BaseParagraphPlugin,
  type PluginTransaction,
} from 'platejs';
import { AIPlugin } from 'platejs/ai/react';
import { BaseCalloutPlugin } from 'platejs/callout';
import { BaseColumnGroupPlugin, BaseColumnItemPlugin } from 'platejs/column';
import { BaseDatePlugin } from 'platejs/date';
import { BaseDetailsPlugin, BaseDetailsSummaryPlugin } from 'platejs/details';
import { BaseExcalidrawPlugin } from 'platejs/excalidraw';
import { BaseFootnotePlugin } from 'platejs/footnote';
import { BaseEquationPlugin, BaseInlineEquationPlugin } from 'platejs/math';
import {
  BaseAudioPlugin,
  BaseFilePlugin,
  BaseImagePlugin,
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
import { BaseUploadPlugin } from 'platejs/upload';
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

type CanTransaction = Omit<PluginTransaction, 'dom' | 'history' | 'plugins'>;

type Item = {
  icon: React.ReactNode;
  isAvailable: (editor: Editor) => boolean;
  label: string;
  onClick?: (editor: Editor) => void;
  onSelect?: (editor: Editor, tx: CanTransaction) => boolean | void;
  focusEditor?: boolean;
  keywords?: readonly string[];
};

const columnsItem = (columns: 2 | 3): Item => ({
  icon: columns === 2 ? <Columns2Icon /> : <Columns3Icon />,
  // Column groups do not nest, so the insert is a no-op inside a column.
  isAvailable: (editor) =>
    editor.plugin(BaseColumnGroupPlugin).installed &&
    !editor.read.nodes.above({ type: BaseColumnItemPlugin }),
  label: `${columns} columns`,
  onSelect: (_editor, tx) =>
    tx.plugin(BaseColumnGroupPlugin).upsert({ columns }, { select: true }),
});

type Group = {
  group: string;
  items: readonly Item[];
};

/**
 * A slash menu item an app adds through `SlashPlugin`'s `items` state. It joins
 * the group with the same name, or starts a new group after the built-in ones.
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
        onSelect: (editor, tx) => upsertHeading(editor, tx, 1),
      },
      {
        icon: <Heading2Icon />,
        isAvailable: (editor) => editor.plugin(BaseHeadingPlugin).installed,
        keywords: ['subtitle', 'h2'],
        label: 'Heading 2',
        onSelect: (editor, tx) => upsertHeading(editor, tx, 2),
      },
      {
        icon: <Heading3Icon />,
        isAvailable: (editor) => editor.plugin(BaseHeadingPlugin).installed,
        keywords: ['subtitle', 'h3'],
        label: 'Heading 3',
        onSelect: (editor, tx) => upsertHeading(editor, tx, 3),
      },
      {
        icon: <ListIcon className="[&:dir(rtl)]:-scale-x-100" />,
        isAvailable: (editor) => editor.plugin(BaseListPlugin).installed,
        keywords: ['unordered', 'ul', '-'],
        label: 'Bulleted list',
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
        onSelect: (_editor, tx) =>
          tx.plugin(BaseListPlugin).upsert({ type: 'task' }, { select: true }),
      },
      {
        icon: <ChevronRightIcon className="[&:dir(rtl)]:rotate-180" />,
        isAvailable: (editor) => editor.plugin(BaseDetailsPlugin).installed,
        keywords: ['collapsible', 'expandable'],
        label: 'Details',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseDetailsPlugin).upsert({}, { select: true }),
      },
      {
        icon: <Code2 />,
        isAvailable: (editor) => editor.plugin(BaseCodeBlockPlugin).installed,
        keywords: ['codeblock', '```'],
        label: 'Code Block',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseCodeBlockPlugin).upsert({}, { select: true }),
      },
      {
        icon: <Table />,
        isAvailable: (editor) => editor.plugin(BaseTablePlugin).installed,
        label: 'Table',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseTablePlugin).upsert({ header: true }, { select: true }),
      },
      {
        icon: <Quote />,
        isAvailable: (editor) => editor.plugin(BaseBlockquotePlugin).installed,
        keywords: ['citation', 'blockquote', 'quote', '>'],
        label: 'Blockquote',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseBlockquotePlugin).upsert({}, { select: true }),
      },
      {
        icon: <LightbulbIcon />,
        isAvailable: (editor) => editor.plugin(BaseCalloutPlugin).installed,
        keywords: ['note'],
        label: 'Callout',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseCalloutPlugin).upsert({}, { select: true }),
      },
    ],
  },
  {
    group: 'Media',
    items: [
      {
        icon: <ImageIcon />,
        isAvailable: (editor) => {
          const upload = editor.plugin(BaseUploadPlugin);

          return (
            upload.installed &&
            editor.plugin(BaseImagePlugin).installed &&
            upload.api.accept('image') !== null
          );
        },
        keywords: ['img', 'picture', 'photo'],
        label: 'Image',
        onSelect: (_editor, tx) =>
          tx
            .plugin(BaseUploadPlugin)
            .upsert({ kind: 'image' }, { select: true }),
      },
      {
        icon: <FilmIcon />,
        isAvailable: (editor) => {
          const upload = editor.plugin(BaseUploadPlugin);

          return (
            upload.installed &&
            editor.plugin(BaseVideoPlugin).installed &&
            upload.api.accept('video') !== null
          );
        },
        keywords: ['movie'],
        label: 'Video',
        onSelect: (_editor, tx) =>
          tx
            .plugin(BaseUploadPlugin)
            .upsert({ kind: 'video' }, { select: true }),
      },
      {
        icon: <AudioLinesIcon />,
        isAvailable: (editor) => {
          const upload = editor.plugin(BaseUploadPlugin);

          return (
            upload.installed &&
            editor.plugin(BaseAudioPlugin).installed &&
            upload.api.accept('audio') !== null
          );
        },
        keywords: ['sound'],
        label: 'Audio',
        onSelect: (_editor, tx) =>
          tx
            .plugin(BaseUploadPlugin)
            .upsert({ kind: 'audio' }, { select: true }),
      },
      {
        icon: <FileUpIcon />,
        isAvailable: (editor) => {
          const upload = editor.plugin(BaseUploadPlugin);

          return (
            upload.installed &&
            editor.plugin(BaseFilePlugin).installed &&
            upload.api.accept('file') !== null
          );
        },
        keywords: ['document', 'attachment'],
        label: 'File',
        onSelect: (_editor, tx) =>
          tx
            .plugin(BaseUploadPlugin)
            .upsert({ kind: 'file' }, { select: true }),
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
        label: 'Equation',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseEquationPlugin).upsert({}, { select: true }),
      },
      {
        icon: <PenToolIcon />,
        isAvailable: (editor) => editor.plugin(BaseExcalidrawPlugin).installed,
        keywords: ['excalidraw'],
        label: 'Excalidraw',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseExcalidrawPlugin).upsert({}, { select: true }),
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
        label: 'Inline Equation',
        onSelect: (_editor, tx) =>
          tx.plugin(BaseInlineEquationPlugin).insert({}, { select: true }),
      },
    ],
  },
];

const isNotInCodeBlock = (editor: Editor) => {
  const codeBlock = editor.plugin(BaseCodeBlockPlugin);

  return (
    !codeBlock.installed ||
    !editor.read.nodes.some({ type: codeBlock.schema.type })
  );
};

export function SlashCombobox({ editableRef }: EditableSiblingProps) {
  return (
    <InlineCombobox
      editableRef={editableRef}
      trigger="/"
      triggerQuery={isNotInCodeBlock}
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
  const allGroups = [
    ...new Set([
      ...groups.map(({ group }) => group),
      ...appItems.map(({ group }) => group),
    ]),
  ].map((group) => ({
    group,
    items: [
      ...(groups.find((each) => each.group === group)?.items ?? []),
      ...appItems
        .filter((item) => item.group === group)
        .map(({ icon: Icon, ...item }) => ({ ...item, icon: <Icon /> })),
    ],
  }));
  // This content mounts when the menu opens, so each item's insert is dry-run
  // once per open rather than on every query keystroke. A lock, the schema,
  // read-only or Suggesting can refuse it.
  const [refused] = React.useState(
    () =>
      new Set(
        allGroups.flatMap(({ items }) =>
          items.flatMap(({ isAvailable, label, onSelect }) =>
            onSelect &&
            isAvailable(editor) &&
            !editor.can((tx) => onSelect(editor, tx))
              ? [label]
              : []
          )
        )
      )
  );
  const availableGroups = allGroups
    .map(({ group, items }) => ({
      group,
      items: items.filter(
        (item) =>
          uploadRules !== undefined &&
          !refused.has(item.label) &&
          item.isAvailable(editor)
      ),
    }))
    .filter(({ items }) => items.length > 0);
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

          {items.map(({ focusEditor, icon, label, onClick, onSelect }) => (
            <InlineComboboxItem
              key={label}
              onClick={() => {
                onClick?.(editor);
              }}
              onSelect={(tx) => onSelect?.(editor, tx)}
              focusEditor={focusEditor}
            >
              <div className="me-2 text-muted-foreground">{icon}</div>
              {label}
            </InlineComboboxItem>
          ))}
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
});

export const SlashKit = [
  SlashPlugin.configure({ slots: { afterEditable: SlashCombobox } }),
];
