'use client';

import {
  CalendarIcon,
  ChevronRightIcon,
  Columns2Icon,
  Columns3Icon,
  FileCodeIcon,
  FilmIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  ImageIcon,
  Link2Icon,
  ListIcon,
  ListOrderedIcon,
  MinusIcon,
  PenToolIcon,
  PilcrowIcon,
  PlusIcon,
  QuoteIcon,
  RadicalIcon,
  SquareIcon,
  SuperscriptIcon,
  TableIcon,
  TableOfContentsIcon,
} from 'lucide-react';
import {
  BaseBlockquotePlugin,
  BaseCodeBlockPlugin,
  BaseHeadingPlugin,
  BaseHorizontalRulePlugin,
  BaseListPlugin,
  BaseParagraphPlugin,
  type Element as PlateElement,
  PLUGINS,
  type PluginTransaction,
} from 'platejs';
import { BaseColumnGroupPlugin } from 'platejs/column';
import { BaseDatePlugin } from 'platejs/date';
import { BaseDetailsPlugin } from 'platejs/details';
import { BaseExcalidrawPlugin } from 'platejs/excalidraw';
import { BaseFootnotePlugin } from 'platejs/footnote';
import { BaseEquationPlugin, BaseInlineEquationPlugin } from 'platejs/math';
import { BaseImagePlugin, BaseMediaEmbedPlugin } from 'platejs/media';
import {
  type Editor,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import { BaseTablePlugin } from 'platejs/table';
import { BaseTocPlugin } from 'platejs/toc';
import * as React from 'react';
import { toast } from 'sonner';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  ToolbarButton,
  ToolbarMenuGroup,
} from '@/registry/components/editor/toolbar';

import { linkPlugin } from './link';

type CanTransaction = Omit<PluginTransaction, 'dom' | 'history' | 'plugins'>;

type Item = {
  icon: React.ReactNode;
  value: string;
  block?: PlateElement;
  focusEditor?: boolean;
  /** The item's insert. The menu runs it, and dry-runs it to disable the item. */
  insert?: (tx: CanTransaction) => unknown;
  label?: string;
  onSelect?: () => void;
};

const blockOf = (
  type: string,
  properties: Readonly<Record<string, unknown>> = {}
): PlateElement => ({ ...properties, children: [{ text: '' }], type });

type Group = {
  group: string;
  items: Item[];
};

const canRestoreFocus = (
  editor: Editor,
  ownerDocument: Document | undefined,
  activeElement: Element | null | undefined
) => {
  const editable = editor.api.dom.editable();
  const currentActiveElement = ownerDocument?.activeElement;

  return (
    editable?.isConnected === true &&
    !editor.read.view.isReadOnly() &&
    (!currentActiveElement ||
      currentActiveElement === ownerDocument?.body ||
      currentActiveElement === activeElement)
  );
};

function getGroups(editor: Editor): Group[] {
  const groups: Group[] = [];
  const basicBlocks: Item[] = [];
  const lists: Item[] = [];
  const media: Item[] = [];
  const advancedBlocks: Item[] = [];
  const inline: Item[] = [];
  const paragraph = editor.plugin(BaseParagraphPlugin);
  const heading = editor.plugin(BaseHeadingPlugin);
  const list = editor.plugin(BaseListPlugin);
  const table = editor.plugin(BaseTablePlugin);
  const codeBlock = editor.plugin(BaseCodeBlockPlugin);
  const blockquote = editor.plugin(BaseBlockquotePlugin);
  const horizontalRule = editor.plugin(BaseHorizontalRulePlugin);
  const details = editor.plugin(BaseDetailsPlugin);
  const image = editor.plugin(BaseImagePlugin);
  const mediaEmbed = editor.plugin(BaseMediaEmbedPlugin);
  const toc = editor.plugin(BaseTocPlugin);
  const column = editor.plugin(BaseColumnGroupPlugin);
  const equation = editor.plugin(BaseEquationPlugin);
  const excalidraw = editor.plugin(BaseExcalidrawPlugin);
  const link = editor.plugin(linkPlugin);
  const date = editor.plugin(BaseDatePlugin);
  const footnote = editor.plugin(BaseFootnotePlugin);
  const inlineEquation = editor.plugin(BaseInlineEquationPlugin);

  if (paragraph.installed) {
    basicBlocks.push({
      icon: <PilcrowIcon />,
      label: 'Paragraph',
      value: PLUGINS.paragraph,
      insert: (tx) =>
        tx.plugin(BaseParagraphPlugin).insert({}, { select: true }),
    });
  }

  if (heading.installed) {
    (
      [
        ['heading-1', 'Heading 1', <Heading1Icon key="heading-1" />, 1],
        ['heading-2', 'Heading 2', <Heading2Icon key="heading-2" />, 2],
        ['heading-3', 'Heading 3', <Heading3Icon key="heading-3" />, 3],
      ] as const
    ).forEach(([value, label, icon, level]) => {
      basicBlocks.push({
        icon,
        label,
        value,
        insert: (tx) =>
          tx.plugin(BaseHeadingPlugin).insert({ level }, { select: true }),
      });
    });
  }

  if (table.installed) {
    basicBlocks.push({
      icon: <TableIcon />,
      label: 'Table',
      value: PLUGINS.table,
      insert: (tx) =>
        tx.plugin(BaseTablePlugin).insert({ header: true }, { select: true }),
    });
  }

  if (codeBlock.installed) {
    basicBlocks.push({
      icon: <FileCodeIcon />,
      label: 'Code',
      value: PLUGINS.codeBlock,
      insert: (tx) =>
        tx.plugin(BaseCodeBlockPlugin).insert({}, { select: true }),
    });
  }

  if (blockquote.installed) {
    basicBlocks.push({
      icon: <QuoteIcon />,
      label: 'Quote',
      value: PLUGINS.blockquote,
      insert: (tx) =>
        tx.plugin(BaseBlockquotePlugin).insert({}, { select: true }),
    });
  }

  if (horizontalRule.installed) {
    basicBlocks.push({
      icon: <MinusIcon />,
      label: 'Divider',
      value: PLUGINS.horizontalRule,
      insert: (tx) =>
        tx.plugin(BaseHorizontalRulePlugin).insert({}, { select: true }),
    });
  }

  if (list.installed) {
    (
      [
        [
          'disc',
          'Bulleted list',
          <ListIcon key="disc" className="[&:dir(rtl)]:-scale-x-100" />,
          'bulleted',
        ],
        [
          'decimal',
          'Numbered list',
          <ListOrderedIcon key="decimal" />,
          'numbered',
        ],
        ['todo', 'To-do list', <SquareIcon key="todo" />, 'task'],
      ] as const
    ).forEach(([value, label, icon, type]) => {
      lists.push({
        icon,
        label,
        value,
        insert: (tx) =>
          tx.plugin(BaseListPlugin).insert({ type }, { select: true }),
      });
    });
  }

  if (details.installed) {
    lists.push({
      icon: <ChevronRightIcon className="[&:dir(rtl)]:rotate-180" />,
      label: 'Details',
      value: PLUGINS.details,
      insert: (tx) => tx.plugin(BaseDetailsPlugin).insert({}, { select: true }),
    });
  }

  if (image.installed) {
    media.push({
      focusEditor: false,
      icon: <ImageIcon />,
      block: blockOf(image.schema.type, { url: 'https://platejs.org/' }),
      label: 'Image',
      value: PLUGINS.image,
      onSelect: () => {
        const current = editor.plugin(BaseImagePlugin);

        if (!current.installed || editor.read.view.isReadOnly()) return;

        const editable = editor.api.dom.editable();
        const ownerDocument = editable?.ownerDocument;
        const activeElement = ownerDocument?.activeElement;

        void current.api
          .insertUrl(
            // oxlint-disable-next-line no-alert -- This copied menu owns its URL input policy.
            () => window.prompt('Enter the URL of the image'),
            { select: true }
          )
          .then((inserted) => {
            if (
              inserted &&
              canRestoreFocus(editor, ownerDocument, activeElement)
            ) {
              editor.api.dom.focus();
            }
          })
          .catch((error: unknown) => {
            console.error('Could not insert the image URL.', error);
          });
      },
    });
  }

  if (mediaEmbed.installed) {
    media.push({
      focusEditor: false,
      icon: <FilmIcon />,
      block: blockOf(mediaEmbed.schema.type, { url: 'https://platejs.org/' }),
      label: 'Embed',
      value: PLUGINS.mediaEmbed,
      onSelect: () => {
        const current = editor.plugin(BaseMediaEmbedPlugin);

        if (!current.installed || editor.read.view.isReadOnly()) return;

        const editable = editor.api.dom.editable();
        const ownerDocument = editable?.ownerDocument;
        const activeElement = ownerDocument?.activeElement;

        void current.api
          .insertUrl(
            () => {
              // oxlint-disable-next-line no-alert -- This copied menu owns its URL input policy.
              const url = window.prompt('Enter the URL of the embed');

              if (!url || current.api.normalizeUrl(url)?.provider) return url;

              toast.error(
                'Paste a YouTube, Vimeo, Dailymotion, Youku, Coub or X link.'
              );

              return null;
            },
            { select: true }
          )
          .then((inserted) => {
            if (
              inserted &&
              canRestoreFocus(editor, ownerDocument, activeElement)
            ) {
              editor.api.dom.focus();
            }
          })
          .catch((error: unknown) => {
            console.error('Could not insert the embed URL.', error);
          });
      },
    });
  }

  if (toc.installed) {
    advancedBlocks.push({
      icon: <TableOfContentsIcon />,
      label: 'Table of contents',
      value: PLUGINS.toc,
      insert: (tx) => tx.plugin(BaseTocPlugin).insert({}, { select: true }),
    });
  }

  if (column.installed) {
    for (const columns of [2, 3] as const) {
      advancedBlocks.push({
        icon: columns === 2 ? <Columns2Icon /> : <Columns3Icon />,
        label: `${columns} columns`,
        value: columns === 2 ? 'action_two_columns' : 'action_three_columns',
        insert: (tx) =>
          tx
            .plugin(BaseColumnGroupPlugin)
            .insert({ columns }, { select: true }),
      });
    }
  }

  if (equation.installed) {
    advancedBlocks.push({
      focusEditor: false,
      icon: <RadicalIcon />,
      label: 'Equation',
      value: PLUGINS.equation,
      insert: (tx) =>
        tx.plugin(BaseEquationPlugin).insert({}, { select: true }),
    });
  }

  if (excalidraw.installed) {
    advancedBlocks.push({
      icon: <PenToolIcon />,
      label: 'Excalidraw',
      value: PLUGINS.excalidraw,
      insert: (tx) =>
        tx.plugin(BaseExcalidrawPlugin).insert({}, { select: true }),
    });
  }

  if (link.installed && 'trigger' in link.api) {
    inline.push({
      focusEditor: false,
      icon: <Link2Icon />,
      label: 'Link',
      value: PLUGINS.link,
      onSelect: () => {
        const current = editor.plugin(linkPlugin);

        if (
          !current.installed ||
          !('trigger' in current.api) ||
          editor.read.view.isReadOnly()
        ) {
          return;
        }

        current.api.trigger({ focused: true });
      },
    });
  }

  if (date.installed) {
    inline.push({
      icon: <CalendarIcon />,
      label: 'Date',
      value: PLUGINS.date,
      insert: (tx) => tx.plugin(BaseDatePlugin).insert({}, { select: true }),
    });
  }

  if (footnote.installed) {
    inline.push({
      icon: <SuperscriptIcon />,
      label: 'Footnote',
      value: 'action_footnote',
      insert: (tx) => tx.plugin(BaseFootnotePlugin).insert(),
    });
  }

  if (inlineEquation.installed) {
    inline.push({
      focusEditor: false,
      icon: <RadicalIcon />,
      label: 'Inline Equation',
      value: PLUGINS.inlineEquation,
      insert: (tx) =>
        tx.plugin(BaseInlineEquationPlugin).insert({}, { select: true }),
    });
  }

  if (basicBlocks.length > 0) {
    groups.push({ group: 'Basic blocks', items: basicBlocks });
  }
  if (lists.length > 0) groups.push({ group: 'Lists', items: lists });
  if (media.length > 0) groups.push({ group: 'Media', items: media });
  if (advancedBlocks.length > 0) {
    groups.push({ group: 'Advanced blocks', items: advancedBlocks });
  }
  if (inline.length > 0) groups.push({ group: 'Inline', items: inline });

  return groups;
}

const noRefusedItems: string[] = [];

const getNoRefusedItems = () => noRefusedItems;

// Each check is a dry run of the item's own insert, so this runs only while
// the menu is open.
const getRefusedItems = (editor: Editor) => {
  const entry = editor.read.selection() ? editor.read.nodes.block() : undefined;

  if (!entry) return noRefusedItems;

  return getGroups(editor).flatMap(({ items }) =>
    items.flatMap(({ block, insert, value }) => {
      if (insert) {
        return editor.can((tx) => {
          insert(tx);
        })
          ? []
          : [value];
      }

      // The media items ask for a URL first, so dry-run their placeholder block.
      return block &&
        !editor.can(
          (tx) => tx.blocks.insert(block, { after: entry[1] }) !== undefined
        )
        ? [value]
        : [];
    })
  );
};

export function InsertToolbarButton() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const groups = getGroups(editor);
  const refused = useEditorSelector(open ? getRefusedItems : getNoRefusedItems);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton
          disabled={readOnly || groups.length === 0}
          pressed={open}
          tooltip="Insert"
          isDropdown
        >
          <PlusIcon />
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        className="flex max-h-[500px] min-w-0 flex-col overflow-y-auto"
        align="start"
      >
        {groups.map(({ group, items }) => (
          <ToolbarMenuGroup key={group} label={group}>
            {items.map(
              ({
                focusEditor = true,
                icon,
                insert,
                label,
                value,
                onSelect,
              }) => (
                <DropdownMenuItem
                  key={value}
                  className="min-w-[180px]"
                  disabled={refused.includes(value)}
                  finalFocus={
                    focusEditor
                      ? () => {
                          if (!editor.read.view.isReadOnly()) {
                            editor.api.dom.focus();
                          }
                        }
                      : false
                  }
                  onSelect={() => {
                    if (editor.read.view.isReadOnly()) return;
                    if (insert) {
                      editor.update((tx) => {
                        insert(tx);
                      });
                    } else {
                      onSelect?.();
                    }
                  }}
                >
                  {icon}
                  {label}
                </DropdownMenuItem>
              )
            )}
          </ToolbarMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
