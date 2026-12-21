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
  LightbulbIcon,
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
  PathApi,
  PLUGINS,
  type PluginTransaction,
  SelectionApi,
} from 'platejs';
import { BaseBoardPlugin } from 'platejs/board';
import { BaseCalloutPlugin } from 'platejs/callout';
import { BaseColumnGroupPlugin } from 'platejs/column';
import { BaseDatePlugin } from 'platejs/date';
import { BaseDetailsPlugin } from 'platejs/details';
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

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet';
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
import {
  useKeyboardToolbarController,
  useToolbarOverlayHold,
} from '@/registry/components/editor/toolbar-overlay';
import { getConfiguredHeadingLevels } from '@/registry/lib/turn-into-block';

import { linkPlugin } from './link';
import {
  MediaUrlAlertDialog,
  MediaUrlPlugin,
  type MediaUrlTarget,
  useLocalMediaUrlDialog,
} from './media-url-dialog';

type CanTransaction = Omit<PluginTransaction, 'dom' | 'history' | 'plugins'>;

type Item = {
  icon: React.ReactNode;
  value: string;
  blockType?: string;
  focusEditor?: boolean;
  /** The item's insert. The menu runs it, and dry-runs it to disable the item. */
  insert?: (tx: CanTransaction) => unknown;
  /** Dry-run-only check for items whose click opens a prompt before inserting. */
  preflight?: (tx: CanTransaction) => unknown;
  label?: string;
  onSelect?: () => void;
};

type Group = {
  group: string;
  items: Item[];
};

function getGroups(
  editor: Editor,
  openMediaUrl: (plugin: MediaUrlTarget) => void
): Group[] {
  const groups: Group[] = [];
  const basicBlocks: Item[] = [];
  const lists: Item[] = [];
  const media: Item[] = [];
  const advancedBlocks: Item[] = [];
  const inline: Item[] = [];
  const paragraph = editor.plugin(BaseParagraphPlugin);
  const headingLevels = getConfiguredHeadingLevels(editor);
  const list = editor.plugin(BaseListPlugin);
  const table = editor.plugin(BaseTablePlugin);
  const codeBlock = editor.plugin(BaseCodeBlockPlugin);
  const blockquote = editor.plugin(BaseBlockquotePlugin);
  const callout = editor.plugin(BaseCalloutPlugin);
  const horizontalRule = editor.plugin(BaseHorizontalRulePlugin);
  const details = editor.plugin(BaseDetailsPlugin);
  const image = editor.plugin(BaseImagePlugin);
  const mediaEmbed = editor.plugin(BaseMediaEmbedPlugin);
  const toc = editor.plugin(BaseTocPlugin);
  const column = editor.plugin(BaseColumnGroupPlugin);
  const equation = editor.plugin(BaseEquationPlugin);
  const board = editor.plugin(BaseBoardPlugin);
  const link = editor.plugin(linkPlugin);
  const date = editor.plugin(BaseDatePlugin);
  const footnote = editor.plugin(BaseFootnotePlugin);
  const inlineEquation = editor.plugin(BaseInlineEquationPlugin);

  if (paragraph.installed) {
    basicBlocks.push({
      blockType: paragraph.schema.type,
      icon: <PilcrowIcon />,
      label: 'Paragraph',
      value: PLUGINS.paragraph,
      insert: (tx) =>
        tx.plugin(BaseParagraphPlugin).insert({}, { select: true }),
    });
  }

  if (headingLevels.length > 0) {
    const allowedHeadingLevels = new Set<number>(headingLevels);
    const headingType = editor.plugin(BaseHeadingPlugin).schema.type;

    (
      [
        ['heading-1', 'Heading 1', <Heading1Icon key="heading-1" />, 1],
        ['heading-2', 'Heading 2', <Heading2Icon key="heading-2" />, 2],
        ['heading-3', 'Heading 3', <Heading3Icon key="heading-3" />, 3],
      ] as const
    ).forEach(([value, label, icon, level]) => {
      if (!allowedHeadingLevels.has(level)) return;

      basicBlocks.push({
        blockType: headingType,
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
      blockType: table.schema.type,
      icon: <TableIcon />,
      label: 'Table',
      value: PLUGINS.table,
      insert: (tx) =>
        tx.plugin(BaseTablePlugin).insert({ header: true }, { select: true }),
    });
  }

  if (codeBlock.installed) {
    basicBlocks.push({
      blockType: codeBlock.schema.type,
      icon: <FileCodeIcon />,
      label: 'Code',
      value: PLUGINS.codeBlock,
      insert: (tx) =>
        tx.plugin(BaseCodeBlockPlugin).insert({}, { select: true }),
    });
  }

  if (blockquote.installed) {
    basicBlocks.push({
      blockType: blockquote.schema.type,
      icon: <QuoteIcon />,
      label: 'Quote',
      value: PLUGINS.blockquote,
      insert: (tx) =>
        tx.plugin(BaseBlockquotePlugin).insert({}, { select: true }),
    });
  }

  if (callout.installed) {
    basicBlocks.push({
      blockType: callout.schema.type,
      icon: <LightbulbIcon />,
      label: 'Callout',
      value: PLUGINS.callout,
      insert: (tx) => tx.plugin(BaseCalloutPlugin).insert({}, { select: true }),
    });
  }

  if (horizontalRule.installed) {
    basicBlocks.push({
      blockType: horizontalRule.schema.type,
      icon: <MinusIcon />,
      label: 'Divider',
      value: PLUGINS.horizontalRule,
      insert: (tx) =>
        tx.plugin(BaseHorizontalRulePlugin).insert({}, { select: true }),
    });
  }

  if (list.installed) {
    const listBlockType = paragraph.installed
      ? paragraph.schema.type
      : 'paragraph';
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
        blockType: listBlockType,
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
      blockType: details.schema.type,
      icon: <ChevronRightIcon className="[&:dir(rtl)]:rotate-180" />,
      label: 'Details',
      value: PLUGINS.details,
      insert: (tx) => tx.plugin(BaseDetailsPlugin).insert({}, { select: true }),
    });
  }

  if (image.installed) {
    media.push({
      blockType: image.schema.type,
      focusEditor: false,
      icon: <ImageIcon />,
      label: 'Image',
      preflight: (tx) =>
        tx
          .plugin(BaseImagePlugin)
          .insert({ url: 'https://platejs.org/' }, { select: true }),
      value: PLUGINS.image,
      onSelect: () => {
        openMediaUrl(BaseImagePlugin);
      },
    });
  }

  if (mediaEmbed.installed) {
    media.push({
      blockType: mediaEmbed.schema.type,
      focusEditor: false,
      icon: <FilmIcon />,
      label: 'Embed',
      preflight: (tx) =>
        tx
          .plugin(BaseMediaEmbedPlugin)
          .insert({ url: 'https://platejs.org/' }, { select: true }),
      value: PLUGINS.mediaEmbed,
      onSelect: () => {
        openMediaUrl(BaseMediaEmbedPlugin);
      },
    });
  }

  if (toc.installed) {
    advancedBlocks.push({
      blockType: toc.schema.type,
      icon: <TableOfContentsIcon />,
      label: 'Table of contents',
      value: PLUGINS.toc,
      insert: (tx) => tx.plugin(BaseTocPlugin).insert({}, { select: true }),
    });
  }

  if (column.installed) {
    for (const columns of [2, 3] as const) {
      advancedBlocks.push({
        blockType: column.schema.type,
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
      blockType: equation.schema.type,
      focusEditor: false,
      icon: <RadicalIcon />,
      label: 'Equation',
      value: PLUGINS.equation,
      insert: (tx) =>
        tx.plugin(BaseEquationPlugin).insert({}, { select: true }),
    });
  }

  if (board.installed) {
    advancedBlocks.push({
      blockType: board.schema.type,
      icon: <PenToolIcon />,
      label: 'Board',
      value: PLUGINS.board,
      insert: (tx) =>
        tx.plugin(BaseBoardPlugin).insert({}, { select: true }) !== undefined,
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
  const selection = editor.read.selection();

  if (!selection) return noRefusedItems;

  const activeRoot = SelectionApi.root(selection);
  const blockEntry =
    activeRoot && activeRoot !== 'main'
      ? editor.read.nodes.block({ at: selection })
      : undefined;
  const nextNestedPath = blockEntry ? PathApi.next(blockEntry[1]) : undefined;

  return getGroups(editor, () => {}).flatMap(({ items }) =>
    items.flatMap(({ blockType, insert, preflight, value }) => {
      if (
        blockType &&
        activeRoot &&
        activeRoot !== 'main' &&
        nextNestedPath &&
        !editor.read.schema.canPlace(
          [{ children: [{ text: '' }], type: blockType }],
          { at: nextNestedPath, replace: false, root: activeRoot }
        )
      ) {
        return [value];
      }

      const probe = insert ?? preflight;

      return probe &&
        !editor.can((tx) => {
          if (probe(tx) === false) return false;

          return undefined;
        })
        ? [value]
        : [];
    })
  );
};

type MobileBottomSheetClose = (options?: { focusEditor?: boolean }) => void;

const MobileBottomSheetCloseContext =
  React.createContext<MobileBottomSheetClose>(() => {});

export function useMobileBottomSheetClose() {
  return React.useContext(MobileBottomSheetCloseContext);
}

export function MobileBottomSheet({
  children,
  dataSlot,
  description,
  open,
  subtitle,
  title,
  onOpenChange,
}: {
  children?: React.ReactNode;
  dataSlot: string;
  description: string;
  open: boolean;
  subtitle?: React.ReactNode;
  title: string;
  onOpenChange: (open: boolean) => void;
}) {
  const editor = useEditor();
  const keyboardToolbar = useKeyboardToolbarController();
  const pendingFocusRef = React.useRef(false);
  useToolbarOverlayHold(open);

  React.useEffect(() => {
    if (open || !pendingFocusRef.current) return;

    pendingFocusRef.current = false;
    if (
      !editor.read.view.isReadOnly() &&
      keyboardToolbar?.mode !== 'block-preview'
    ) {
      editor.api.dom.focus();
    }
  }, [editor, keyboardToolbar?.mode, open]);

  const close: MobileBottomSheetClose = React.useCallback(
    ({ focusEditor = false } = {}) => {
      const shouldFocus =
        focusEditor && keyboardToolbar?.mode !== 'block-preview';

      if (shouldFocus) pendingFocusRef.current = true;
      onOpenChange(false);
      if (shouldFocus && !editor.read.view.isReadOnly()) {
        editor.api.dom.focus();
      }
    },
    [editor, keyboardToolbar?.mode, onOpenChange]
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {open ? (
        <SheetContent
          className="ignore-click-outside/toolbar z-60 flex max-h-[75dvh] flex-col gap-0 rounded-t-2xl p-0 pb-[env(safe-area-inset-bottom)]"
          data-slot={dataSlot}
          showCloseButton={false}
          side="bottom"
        >
          <div
            aria-hidden
            className="mx-auto mt-2 mb-1 h-1 w-9 shrink-0 rounded-full bg-muted-foreground/30"
          />
          <div className="flex items-center justify-between border-b border-border/60 px-4 py-2">
            <div className="min-w-0">
              <SheetTitle className="text-sm font-semibold">{title}</SheetTitle>
              {subtitle ? (
                <p className="truncate text-xs text-muted-foreground">
                  {subtitle}
                </p>
              ) : null}
            </div>
            <SheetDescription className="sr-only">
              {description}
            </SheetDescription>
            <button
              className="rounded-md px-2 py-1 text-sm font-medium text-muted-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-accent active:text-foreground"
              type="button"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </button>
          </div>
          <MobileBottomSheetCloseContext value={close}>
            {children}
          </MobileBottomSheetCloseContext>
        </SheetContent>
      ) : null}
    </Sheet>
  );
}

function InsertBlockSheetBody({
  onOpenMediaUrl,
}: {
  onOpenMediaUrl: (plugin: MediaUrlTarget) => void;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const keyboardToolbar = useKeyboardToolbarController();
  const close = useMobileBottomSheetClose();
  const groups = getGroups(editor, onOpenMediaUrl);
  const refused = useEditorSelector(getRefusedItems);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
      {groups.map(({ group, items }) => (
        <section key={group} className="pt-3">
          <div className="px-1 pb-1.5 text-xs font-medium text-muted-foreground">
            {group}
          </div>
          <div className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-card">
            {items.map(
              ({
                focusEditor = true,
                icon,
                insert,
                label,
                value,
                onSelect,
              }) => {
                const disabled = readOnly || refused.includes(value);

                return (
                  <button
                    key={value}
                    className="flex min-h-11 w-full items-center gap-3 px-3.5 text-left text-sm text-foreground transition-colors active:bg-accent disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
                    disabled={disabled}
                    type="button"
                    onClick={() => {
                      if (editor.read.view.isReadOnly()) return;

                      if (insert) {
                        const shouldFocus =
                          focusEditor &&
                          keyboardToolbar?.mode !== 'block-preview';

                        close({ focusEditor: shouldFocus });
                        editor.update((tx) => {
                          insert(tx);
                        });
                        if (shouldFocus) {
                          editor.api.dom.focus();
                        }
                      } else {
                        close();
                        onSelect?.();
                      }
                    }}
                  >
                    {icon}
                    <span className="truncate">{label}</span>
                  </button>
                );
              }
            )}
          </div>
        </section>
      ))}
    </div>
  );
}

export function InsertBlockSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const editor = useEditor();
  const mediaUrlInstalled = editor.plugin(MediaUrlPlugin).installed;
  const localUrlDialog = useLocalMediaUrlDialog();
  const openMediaUrl = (plugin: MediaUrlTarget) => {
    const mediaUrl = editor.plugin(MediaUrlPlugin);

    if (mediaUrl.installed) {
      mediaUrl.api.open(plugin, { select: true });
    } else {
      localUrlDialog.open(plugin, { select: true });
    }
  };

  return (
    <>
      <MobileBottomSheet
        dataSlot="insert-block-sheet"
        description="Choose a block or element to insert into the document"
        open={open}
        title="Insert block"
        onOpenChange={onOpenChange}
      >
        <InsertBlockSheetBody onOpenMediaUrl={openMediaUrl} />
      </MobileBottomSheet>

      {!mediaUrlInstalled && (open || localUrlDialog.props.open) ? (
        <MediaUrlAlertDialog {...localUrlDialog.props} />
      ) : null}
    </>
  );
}

export function InsertToolbarButton() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const mediaUrlInstalled = editor.plugin(MediaUrlPlugin).installed;
  const localUrlDialog = useLocalMediaUrlDialog();
  const groups = getGroups(editor, (plugin) => {
    const mediaUrl = editor.plugin(MediaUrlPlugin);

    if (mediaUrl.installed) {
      mediaUrl.api.open(plugin, { select: true });
    } else {
      localUrlDialog.open(plugin, { select: true });
    }
  });
  const refused = useEditorSelector(open ? getRefusedItems : getNoRefusedItems);

  return (
    <>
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
          className="flex max-h-[min(500px,var(--available-height,var(--radix-dropdown-menu-content-available-height,500px)))] min-w-0 flex-col overflow-y-auto"
          align="start"
          onFinalFocus={(event) => {
            if (!editor.read.view.isReadOnly()) {
              event.preventDefault();
              editor.api.dom.focus();
            }
          }}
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
                    finalFocus={focusEditor ? undefined : false}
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

      {mediaUrlInstalled ? null : (
        <MediaUrlAlertDialog {...localUrlDialog.props} />
      )}
    </>
  );
}
