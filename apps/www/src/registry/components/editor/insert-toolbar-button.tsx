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
  PLUGINS,
  type PluginTransaction,
  pathNext,
  selectionRoot,
  focusEditor as plateFocusEditor,
  nodesBlock,
  schemaCanPlace,
  selectionGet,
  blockquoteInsert,
  blocksInsert,
  codeBlockInsert,
  headingInsert,
  horizontalRuleInsert,
  listInsert,
  hasPlugin,
  pluginElementType,
} from 'platejs';
import { BaseBoardPlugin, boardInsert } from 'platejs/board';
import { BaseCalloutPlugin, calloutInsert } from 'platejs/callout';
import { BaseColumnGroupPlugin, columnGroupInsert } from 'platejs/column';
import { BaseDatePlugin, dateInsert } from 'platejs/date';
import { BaseDetailsPlugin, detailsInsert } from 'platejs/details';
import { BaseFootnotePlugin, footnoteInsert } from 'platejs/footnote';
import {
  BaseEquationPlugin,
  BaseInlineEquationPlugin,
  equationInsert,
  inlineEquationInsert,
} from 'platejs/math';
import {
  BaseImagePlugin,
  BaseMediaEmbedPlugin,
  imageInsert,
  mediaEmbedInsert,
} from 'platejs/media';
import {
  type Editor,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import { BaseTablePlugin, tableInsert } from 'platejs/table';
import { BaseTocPlugin, tocInsert } from 'platejs/toc';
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
import { useToolbarOverlayHold } from '@/registry/components/editor/toolbar-overlay';
import { getConfiguredHeadingLevels } from '@/registry/lib/turn-into-block';

import { hasLinkForm, triggerLink } from './link';
import {
  MediaUrlAlertDialog,
  MediaUrlPlugin,
  type MediaUrlTarget,
  openMediaUrlDialog,
  useLocalMediaUrlDialog,
} from './media-url-dialog';

type CanTransaction = PluginTransaction;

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
  const headingLevels = getConfiguredHeadingLevels(editor);
  if (hasPlugin(editor, BaseParagraphPlugin)) {
    basicBlocks.push({
      blockType: pluginElementType(editor, BaseParagraphPlugin),
      icon: <PilcrowIcon />,
      label: 'Paragraph',
      value: PLUGINS.paragraph,
      insert: (tx) =>
        blocksInsert(
          tx,
          {
            children: [{ text: '' }],
            type: pluginElementType(editor, BaseParagraphPlugin),
          },
          { select: true }
        ),
    });
  }

  if (headingLevels.length > 0) {
    const allowedHeadingLevels = new Set<number>(headingLevels);
    const headingType = pluginElementType(editor, BaseHeadingPlugin);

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
        insert: (tx) => headingInsert(tx, { level }, { select: true }),
      });
    });
  }

  if (hasPlugin(editor, BaseTablePlugin)) {
    basicBlocks.push({
      blockType: pluginElementType(editor, BaseTablePlugin),
      icon: <TableIcon />,
      label: 'Table',
      value: PLUGINS.table,
      insert: (tx) => tableInsert(tx, { header: true }, { select: true }),
    });
  }

  if (hasPlugin(editor, BaseCodeBlockPlugin)) {
    basicBlocks.push({
      blockType: pluginElementType(editor, BaseCodeBlockPlugin),
      icon: <FileCodeIcon />,
      label: 'Code',
      value: PLUGINS.codeBlock,
      insert: (tx) => codeBlockInsert(tx, {}, { select: true }),
    });
  }

  if (hasPlugin(editor, BaseBlockquotePlugin)) {
    basicBlocks.push({
      blockType: pluginElementType(editor, BaseBlockquotePlugin),
      icon: <QuoteIcon />,
      label: 'Quote',
      value: PLUGINS.blockquote,
      insert: (tx) => blockquoteInsert(tx, {}, { select: true }),
    });
  }

  if (hasPlugin(editor, BaseCalloutPlugin)) {
    basicBlocks.push({
      blockType: pluginElementType(editor, BaseCalloutPlugin),
      icon: <LightbulbIcon />,
      label: 'Callout',
      value: PLUGINS.callout,
      insert: (tx) => calloutInsert(tx, {}, { select: true }),
    });
  }

  if (hasPlugin(editor, BaseHorizontalRulePlugin)) {
    basicBlocks.push({
      blockType: pluginElementType(editor, BaseHorizontalRulePlugin),
      icon: <MinusIcon />,
      label: 'Divider',
      value: PLUGINS.horizontalRule,
      insert: (tx) => horizontalRuleInsert(tx, {}, { select: true }),
    });
  }

  if (hasPlugin(editor, BaseListPlugin)) {
    const listBlockType = hasPlugin(editor, BaseParagraphPlugin)
      ? pluginElementType(editor, BaseParagraphPlugin)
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
        insert: (tx) => listInsert(tx, { type }, { select: true }),
      });
    });
  }

  if (hasPlugin(editor, BaseDetailsPlugin)) {
    lists.push({
      blockType: pluginElementType(editor, BaseDetailsPlugin),
      icon: <ChevronRightIcon className="[&:dir(rtl)]:rotate-180" />,
      label: 'Details',
      value: PLUGINS.details,
      insert: (tx) => detailsInsert(tx, {}, { select: true }),
    });
  }

  if (hasPlugin(editor, BaseImagePlugin)) {
    media.push({
      blockType: pluginElementType(editor, BaseImagePlugin),
      focusEditor: false,
      icon: <ImageIcon />,
      label: 'Image',
      preflight: (tx) =>
        imageInsert(tx, { url: 'https://platejs.org/' }, { select: true }),
      value: PLUGINS.image,
      onSelect: () => {
        openMediaUrl(BaseImagePlugin);
      },
    });
  }

  if (hasPlugin(editor, BaseMediaEmbedPlugin)) {
    media.push({
      blockType: pluginElementType(editor, BaseMediaEmbedPlugin),
      focusEditor: false,
      icon: <FilmIcon />,
      label: 'Embed',
      preflight: (tx) =>
        mediaEmbedInsert(tx, { url: 'https://platejs.org/' }, { select: true }),
      value: PLUGINS.mediaEmbed,
      onSelect: () => {
        openMediaUrl(BaseMediaEmbedPlugin);
      },
    });
  }

  if (hasPlugin(editor, BaseTocPlugin)) {
    advancedBlocks.push({
      blockType: pluginElementType(editor, BaseTocPlugin),
      icon: <TableOfContentsIcon />,
      label: 'Table of contents',
      value: PLUGINS.toc,
      insert: (tx) => tocInsert(tx, {}, { select: true }),
    });
  }

  if (hasPlugin(editor, BaseColumnGroupPlugin)) {
    for (const columns of [2, 3] as const) {
      advancedBlocks.push({
        blockType: pluginElementType(editor, BaseColumnGroupPlugin),
        icon: columns === 2 ? <Columns2Icon /> : <Columns3Icon />,
        label: `${columns} columns`,
        value: columns === 2 ? 'action_two_columns' : 'action_three_columns',
        insert: (tx) => columnGroupInsert(tx, { columns }, { select: true }),
      });
    }
  }

  if (hasPlugin(editor, BaseEquationPlugin)) {
    advancedBlocks.push({
      blockType: pluginElementType(editor, BaseEquationPlugin),
      focusEditor: false,
      icon: <RadicalIcon />,
      label: 'Equation',
      value: PLUGINS.equation,
      insert: (tx) => equationInsert(tx, {}, { select: true }),
    });
  }

  if (hasPlugin(editor, BaseBoardPlugin)) {
    advancedBlocks.push({
      blockType: pluginElementType(editor, BaseBoardPlugin),
      icon: <PenToolIcon />,
      label: 'Board',
      value: PLUGINS.board,
      insert: (tx) => boardInsert(tx, {}, { select: true }) !== undefined,
    });
  }

  if (hasLinkForm(editor)) {
    inline.push({
      focusEditor: false,
      icon: <Link2Icon />,
      label: 'Link',
      value: PLUGINS.link,
      onSelect: () => {
        if (!hasLinkForm(editor) || editor.state.readOnly) {
          return;
        }

        triggerLink(editor, { focused: true });
      },
    });
  }

  if (hasPlugin(editor, BaseDatePlugin)) {
    inline.push({
      icon: <CalendarIcon />,
      label: 'Date',
      value: PLUGINS.date,
      insert: (tx) => dateInsert(tx, {}, { select: true }),
    });
  }

  if (hasPlugin(editor, BaseFootnotePlugin)) {
    inline.push({
      icon: <SuperscriptIcon />,
      label: 'Footnote',
      value: 'action_footnote',
      insert: (tx) => footnoteInsert(tx),
    });
  }

  if (hasPlugin(editor, BaseInlineEquationPlugin)) {
    inline.push({
      focusEditor: false,
      icon: <RadicalIcon />,
      label: 'Inline Equation',
      value: PLUGINS.inlineEquation,
      insert: (tx) => inlineEquationInsert(tx, {}, { select: true }),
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
  const selection = selectionGet(editor);

  if (!selection) return noRefusedItems;

  const activeRoot = selectionRoot(selection);
  const blockEntry =
    activeRoot && activeRoot !== 'main'
      ? nodesBlock(editor, { at: selection })
      : undefined;
  const nextNestedPath = blockEntry ? pathNext(blockEntry[1]) : undefined;

  return getGroups(editor, () => {}).flatMap(({ items }) =>
    items.flatMap(({ blockType, insert, preflight, value }) => {
      if (
        blockType &&
        activeRoot &&
        activeRoot !== 'main' &&
        nextNestedPath &&
        !schemaCanPlace(
          editor,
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
  const pendingFocusRef = React.useRef(false);
  useToolbarOverlayHold(open);

  React.useEffect(() => {
    if (open || !pendingFocusRef.current) return;

    pendingFocusRef.current = false;
    if (!editor.state.readOnly) {
      plateFocusEditor(editor);
    }
  }, [editor, open]);

  const close: MobileBottomSheetClose = React.useCallback(
    ({ focusEditor = false } = {}) => {
      if (focusEditor) pendingFocusRef.current = true;
      onOpenChange(false);
      if (focusEditor && !editor.state.readOnly) {
        plateFocusEditor(editor);
      }
    },
    [editor, onOpenChange]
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
                      if (editor.state.readOnly) return;

                      if (insert) {
                        close({ focusEditor });
                        editor.update((tx) => {
                          insert(tx);
                        });
                        if (focusEditor) {
                          plateFocusEditor(editor);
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
  const mediaUrlInstalled = hasPlugin(editor, MediaUrlPlugin);
  const localUrlDialog = useLocalMediaUrlDialog();
  const openMediaUrl = (plugin: MediaUrlTarget) => {
    if (hasPlugin(editor, MediaUrlPlugin)) {
      openMediaUrlDialog(editor, plugin, { select: true });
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
  const mediaUrlInstalled = hasPlugin(editor, MediaUrlPlugin);
  const localUrlDialog = useLocalMediaUrlDialog();
  const groups = getGroups(editor, (plugin) => {
    if (hasPlugin(editor, MediaUrlPlugin)) {
      openMediaUrlDialog(editor, plugin, { select: true });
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
          data-editor-keep-selection-visible=""
          onFinalFocus={(event) => {
            if (!editor.state.readOnly) {
              event.preventDefault();
              plateFocusEditor(editor);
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
                      if (editor.state.readOnly) return;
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
