'use client';

import { cn } from 'cn';
import {
  ArrowDownToLineIcon,
  ArrowLeftToLineIcon,
  ArrowRightToLineIcon,
  ArrowUpToLineIcon,
  AtSignIcon,
  BaselineIcon,
  BoldIcon,
  CheckIcon,
  Code2Icon,
  CopyIcon,
  ImageIcon,
  ItalicIcon,
  KeyboardIcon,
  Link2Icon,
  MessageSquareTextIcon,
  MoreHorizontalIcon,
  PencilLineIcon,
  PlusIcon,
  SmilePlusIcon,
  StrikethroughIcon,
  Trash2Icon,
  UnderlineIcon,
} from 'lucide-react';
import {
  BoldPlugin,
  CodePlugin,
  definePlugin,
  elementOf,
  FormattingPlugin,
  getPluginStore,
  hasPlugin,
  IndentPlugin,
  isCollapsed,
  ItalicPlugin,
  KbdPlugin,
  MentionPlugin,
  rangeOf,
  ScriptPlugin,
  selectionOf,
  StrikethroughPlugin,
  TextAlignPlugin,
  textOf,
  UnderlinePlugin,
} from 'platejs';
import { commentsCreateThread, commentsSetActive } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { blurEditor, focusEditor } from 'platejs/dom';
import { ImagePlugin } from 'platejs/media';
import {
  type Editor,
  slotView,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import {
  UploadPlugin,
  type UploadPluginState,
  uploadSubmit,
} from 'platejs/upload';
import * as React from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import {
  useCoarsePointer,
  useHorizontalTouchSwipeScroll,
  useKeyboardToolbarMenuSide,
  useYieldFloatingToolbar,
} from '@/registry/components/editor/toolbar-overlay';
import { useHorizontalScrollFades } from '@/registry/hooks/use-horizontal-scroll-fades';
import { useIsEditorPreviewMode } from '@/registry/lib/editor-facets';
import {
  getOptionalSyncApi,
  useOptionalSyncStatus,
} from '@/registry/lib/sync-status';

import { AIToolbarButton } from './ai-toolbar-button';
import {
  areEditable,
  CommandItems,
  pastSibling,
  readMenuKeys,
  runBlockCommand,
  useBlockCommands,
} from './block-commands';
import { BlockMenuFooter, copyBlockLink, readMenuBlocks } from './block-meta';
import { changeCommentWithToast, createCommentValue } from './comment';
import { CommentToolbarButton } from './comment-toolbar-button';
import { useEditorActionGuard } from './editor-action-guard';
import { InlineEquationToolbarButton } from './equation-toolbar-button';
import {
  FloatingToolbar,
  hasTableCellSelection,
  useIsKeyboardToolbar,
} from './floating-toolbar';
import { TextColorToolbarButton } from './font-color-toolbar-button';
import { RedoToolbarButton, UndoToolbarButton } from './history-toolbar-button';
import { InsertBlockSheet } from './insert-toolbar-button';
import { LinkToolbarButton } from './link-toolbar-button';
import { MarkToolbarButton } from './mark-toolbar-button';
import {
  MediaUrlAlertDialog,
  MediaUrlPlugin,
  openMediaUrlDialog,
  useLocalMediaUrlDialog,
} from './media-url-dialog';
import {
  SuggestEdits,
  SuggestionToolbarButton,
} from './suggestion-toolbar-button';
import { TurnIntoToolbarButton } from './turn-into-toolbar-button';

const TEXT_BUTTON = 'w-auto px-2.5 text-[13px] font-normal';
/** For commands that are not in `readBarCommands`. */
const UNTRIED = { tried: false };
const FLIP_IN_RTL = '[&:dir(rtl)]:-scale-x-100';
const PARTS = { Item: DropdownMenuItem, Shortcut: DropdownMenuShortcut };
const mark = (
  plugin: React.ComponentProps<typeof MarkToolbarButton>['plugin'],
  tooltip: string,
  icon: React.ReactNode
) => (
  <MarkToolbarButton key={tooltip} plugin={plugin} tooltip={tooltip}>
    {icon}
  </MarkToolbarButton>
);
const MARKS = [
  mark(BoldPlugin, 'Bold', <BoldIcon />),
  mark(ItalicPlugin, 'Italic', <ItalicIcon />),
  mark(UnderlinePlugin, 'Underline', <UnderlineIcon />),
  mark(StrikethroughPlugin, 'Strikethrough', <StrikethroughIcon />),
];

/** Whether the sync server takes nothing from this user. */
function useSyncReadOnly() {
  const editor = useEditor();
  const syncApi = getOptionalSyncApi(editor);
  const { access, connection } = useOptionalSyncStatus(syncApi ? editor : null);

  return syncApi !== null && (connection === 'stopped' || access === 'read');
}

function useHasSelectedText() {
  return useEditorSelector(
    (current) => {
      const range = rangeOf(selectionOf(current));

      return !!range && !isCollapsed(range);
    },
    { dependsOn: 'selection' }
  );
}

function CollaborationToolbarGroup() {
  return (
    <ToolbarGroup>
      <CommentToolbarButton className="gap-1.5 px-2 text-[13px] font-normal">
        <MessageSquareTextIcon className="size-3.5 shrink-0" />
        <span>Comment</span>
      </CommentToolbarButton>
      <SuggestionToolbarButton />
    </ToolbarGroup>
  );
}

/** A button with a menu, which gives the focus back to the editor. */
function MenuButton({
  button,
  children,
  label,
  menu,
  restoreFocus = true,
  yieldDesktop = false,
}: {
  button: Partial<React.ComponentProps<typeof ToolbarButton>>;
  children: React.ReactNode;
  label: string;
  menu: Partial<React.ComponentProps<typeof DropdownMenuContent>> & {
    'data-slot'?: string;
  };
  restoreFocus?: boolean;
  yieldDesktop?: boolean;
}) {
  const editor = useEditor();
  const [open, setOpen] = React.useState(false);

  useYieldFloatingToolbar(yieldDesktop && open, { mode: 'desktop' });

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger>
        <ToolbarButton
          aria-label={label}
          pressed={open}
          tooltip={label}
          {...button}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={6}
        onFinalFocus={(event) => {
          event.preventDefault();
          if (restoreFocus) focusEditor(editor);
        }}
        {...menu}
        className={cn(
          'ignore-click-outside/toolbar flex animate-none! rounded-lg border border-border bg-popover p-1 shadow-md transition-none! [&_[role=menuitem]]:whitespace-nowrap',
          menu.className
        )}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MobileImageToolbarButton() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const urlDialog = useLocalMediaUrlDialog();
  // Null without uploads, and then the button asks for a URL.
  const accept = useEditorSelector(
    (current) => {
      if (!hasPlugin(current, UploadPlugin)) return null;
      const store = getPluginStore(current, UploadPlugin);
      const types = (store.get() as UploadPluginState).accept?.('image');
      if (!types) return null;

      return types.map((type) => type.trim()).join(',') || 'image/*';
    },
    { dependsOn: 'configuration' }
  );

  if (!hasPlugin(editor, ImagePlugin)) return null;

  return (
    <>
      {!readOnly && accept !== null && (
        <input
          ref={fileInputRef}
          accept={accept}
          aria-hidden="true"
          className="hidden"
          multiple
          tabIndex={-1}
          type="file"
          onChange={({ target }) => {
            const files = [...(target.files ?? [])];

            target.value = '';
            if (files[0]) uploadSubmit(editor, files, { kind: 'image' });
          }}
        />
      )}
      <ToolbarButton
        aria-label="Insert image"
        disabled={readOnly}
        tooltip="Insert image"
        onClick={() => {
          if (editor.readOnly) return;
          if (fileInputRef.current) fileInputRef.current.click();
          else if (hasPlugin(editor, MediaUrlPlugin)) {
            openMediaUrlDialog(editor, ImagePlugin, { select: true });
          } else urlDialog.open(ImagePlugin, { select: true });
        }}
      >
        <ImageIcon />
      </ToolbarButton>
      {urlDialog.props.open && <MediaUrlAlertDialog {...urlDialog.props} />}
    </>
  );
}

/** Emoji that start a comment thread on the selected text. */
function ReactionItems({ className }: { className: string }) {
  const editor = useEditor();
  const guard = useEditorActionGuard();
  const syncReadOnly = useSyncReadOnly();
  const expanded = useHasSelectedText();

  const react = async (emoji: string) => {
    if ((guard && !guard('comment')) || syncReadOnly) return;

    const range = rangeOf(selectionOf(editor));
    if (!range || isCollapsed(range)) return;

    const result = await changeCommentWithToast('Could not save comment', () =>
      commentsCreateThread(editor, {
        body: createCommentValue(emoji),
        excerpt: textOf(editor, range),
        target: { range, type: 'range' },
      })
    );

    if (result?.status === 'applied') {
      commentsSetActive(editor, [result.value]);
    }
  };

  return ['👍', '❤️', '🎉', '👀', '😂', '🚀'].map((emoji) => (
    <DropdownMenuItem
      key={emoji}
      aria-label={`React with ${emoji}`}
      className={`${className} justify-center rounded-md p-0 text-base`}
      disabled={!expanded}
      onSelect={() => void react(emoji)}
    >
      {emoji}
    </DropdownMenuItem>
  ));
}

function MobileReactionToolbarButton({ side }: { side: 'bottom' | 'top' }) {
  const guard = useEditorActionGuard();
  const syncReadOnly = useSyncReadOnly();
  const disabled = !useHasSelectedText();

  return hasPlugin(useEditor(), CommentsPlugin) && (!syncReadOnly || guard) ? (
    <MenuButton
      button={{ children: <SmilePlusIcon />, disabled }}
      label="React"
      menu={{
        align: 'start',
        className: 'gap-0.5',
        'data-slot': 'reaction-menu',
        side,
      }}
    >
      <ReactionItems className="size-9" />
    </MenuButton>
  ) : null;
}

function MenuSection({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) {
  return (
    <DropdownMenuGroup aria-label={label}>
      <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
        {label}
      </DropdownMenuLabel>
      <div className="flex gap-0.5 px-1 pb-0.5">{children}</div>
    </DropdownMenuGroup>
  );
}

function AlignItems({
  commands: { has, rows, run },
}: {
  commands: ReturnType<typeof useBlockCommands>;
}) {
  return has('align') ? (
    <MenuSection label="Align">
      {rows
        .filter(({ def, group }) => group === 'align' && !!def.icon)
        .map(({ def, enabled, toggled }) => (
          <DropdownMenuItem
            key={def.id}
            aria-checked={toggled}
            aria-label={def.id}
            className="size-8 justify-center rounded-md p-0 aria-checked:bg-foreground/10"
            disabled={!enabled}
            role="menuitemradio"
            onSelect={() => run(toggled ? 'Align default' : def.id)}
          >
            {def.icon}
          </DropdownMenuItem>
        ))}
    </MenuSection>
  ) : null;
}

function MobileMoreMenuItems() {
  const editor = useEditor();
  const commands = useBlockCommands('floating');
  const { has, hasBlocks } = commands;
  const hasFormats = has('align', 'clear', 'marks');
  const list = (group: string) => (
    <CommandItems
      commands={commands}
      group={group}
      parts={PARTS}
      showShortcuts={false}
    />
  );

  return (
    <>
      {list('ai')}
      {has('ai') && (hasBlocks || hasFormats) && <DropdownMenuSeparator />}

      {hasBlocks && (
        <DropdownMenuGroup>
          {list('duplicate')}
          <DropdownMenuItem
            onSelect={() => {
              const [block] = readMenuBlocks(editor);

              if (block) void copyBlockLink(editor, block[0]);
            }}
          >
            <Link2Icon />
            Copy link to block
          </DropdownMenuItem>
          {list('insert')}
          {list('block')}
        </DropdownMenuGroup>
      )}

      {hasBlocks && hasFormats && <DropdownMenuSeparator />}
      {list('clear')}
      <SuggestEdits>
        {({ disabled, isSuggesting, toggle }) => (
          <DropdownMenuItem disabled={disabled} onSelect={toggle}>
            <PencilLineIcon />
            {isSuggesting ? 'Turn off suggesting' : 'Suggest edits'}
            {isSuggesting && <CheckIcon className="ms-auto" />}
          </DropdownMenuItem>
        )}
      </SuggestEdits>
      {list('marks')}
      <AlignItems commands={commands} />

      {hasBlocks && (
        <div className="mt-1 border-t border-border/60 pt-1 [&_[data-slot=block-menu-footer]]:mx-0 [&_[data-slot=block-menu-footer]]:mt-0 [&_[data-slot=block-menu-footer]]:border-t-0">
          <BlockMenuFooter />
        </div>
      )}
    </>
  );
}

const readMobileMode = (editor: Editor): 'block' | 'format' | 'node' => {
  const selection = selectionOf(editor);

  if (selection?.kind === 'node' && selection.keys.length > 0) {
    const isCells =
      hasTableCellSelection(editor) ||
      (selection.keys.length > 1 &&
        selection.keys.every((key) =>
          /^(?:t[dh]|table_?(?:header_?)?cell)$/i.test(
            elementOf(editor, key)?.node.type ?? ''
          )
        ));
    if (!isCells) return 'node';
  }
  const range = rangeOf(selection);

  return range && !isCollapsed(range) ? 'format' : 'block';
};

/** The block commands that can run, found without a try of each one because it is asked on every edit. */
const readBarCommands = (editor: Editor) => {
  const keys = readMenuKeys(editor);
  const editable = areEditable(editor, keys);

  return [
    keys.length > 0 && 'Duplicate',
    editable && 'Delete',
    editable && pastSibling(editor, keys, 'previous') && 'Move up',
    editable && pastSibling(editor, keys, 'next') && 'Move down',
  ]
    .filter(Boolean)
    .join(',');
};

/** Buttons between two separators. */
const bar = (...children: React.ReactNode[]) =>
  React.createElement(ToolbarGroup, { className: 'items-center' }, ...children);

function MobileKeyboardToolbarButtons() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const isPreview = useIsEditorPreviewMode(editor);
  const side = useKeyboardToolbarMenuSide();
  const [insertOpen, setInsertOpen] = React.useState(false);
  const [scrollElement, setScrollElement] =
    React.useState<HTMLDivElement | null>(null);
  const scrollFades = useHorizontalScrollFades(scrollElement);
  useHorizontalTouchSwipeScroll(scrollElement);
  const mode = useEditorSelector(readMobileMode, { dependsOn: 'selection' });
  const enabled = useEditorSelector(readBarCommands, {
    dependsOn: ['document', 'selection'],
  });

  if (readOnly) return <CollaborationToolbarGroup />;

  const isNode = mode === 'node';
  const command = (
    id: string,
    label: string,
    icon: React.ReactNode,
    { className, tried = true }: { className?: string; tried?: boolean } = {}
  ) => (
    <ToolbarButton
      aria-label={label}
      className={className}
      disabled={isPreview || (tried && !enabled.split(',').includes(id))}
      tooltip={label}
      onClick={() => {
        // The keyboard stays as it is for actions on selected blocks.
        if (!isNode && id !== 'Delete') focusEditor(editor);
        runBlockCommand(editor, 'floating', id);
      }}
    >
      {icon}
    </ToolbarButton>
  );
  const up = command('Move up', 'Move block up', <ArrowUpToLineIcon />);
  const down = command('Move down', 'Move block down', <ArrowDownToLineIcon />);
  const remove = command('Delete', 'Delete block', <Trash2Icon />, {
    className: isNode ? 'text-destructive hover:text-destructive' : undefined,
  });
  const indents = hasPlugin(editor, IndentPlugin) && (
    <>
      {command(
        'Outdent',
        'Outdent',
        <ArrowLeftToLineIcon className={FLIP_IN_RTL} />,
        UNTRIED
      )}
      {command(
        'Indent',
        'Indent',
        <ArrowRightToLineIcon className={FLIP_IN_RTL} />,
        UNTRIED
      )}
    </>
  );
  const more = (
    <MenuButton
      button={{
        children: 'More',
        className: `${TEXT_BUTTON} gap-1`,
        disabled: !enabled,
        isDropdown: true,
      }}
      label="More"
      restoreFocus={!isNode}
      yieldDesktop
      menu={{
        className:
          'max-h-[min(var(--available-height,320px),var(--keyboard-toolbar-menu-max-height,50dvh))] min-w-[210px] flex-col overflow-y-auto',
        'data-slot': 'mobile-more-menu',
        side,
      }}
    >
      <MobileMoreMenuItems />
    </MenuButton>
  );

  return (
    <>
      <div
        className="flex w-full min-w-0 items-center [&_[data-slot=toolbar-group-separator]]:mx-0 [&_[data-slot=toolbar-group-separator]]:h-6 [&_[data-slot=toolbar-group-separator]]:bg-border/60 [&_button]:h-10 [&_button]:min-h-10 [&_button]:min-w-10"
        data-mobile-toolbar-mode={mode}
      >
        {mode !== 'format' && (
          <div className="flex shrink-0 items-center border-e border-border/60">
            <ToolbarButton
              aria-expanded={insertOpen}
              aria-haspopup="dialog"
              aria-label="Insert block"
              className="w-auto gap-0.5 px-2"
              isDropdown
              tooltip="Insert block"
              onClick={() => setInsertOpen(true)}
            >
              <PlusIcon />
            </ToolbarButton>
          </div>
        )}

        <div className="relative flex min-w-0 flex-1 items-center overflow-hidden">
          <div
            ref={setScrollElement}
            className="no-scrollbar flex min-w-0 flex-1 touch-pan-x [scrollbar-width:none] items-center overflow-x-auto overscroll-none whitespace-nowrap [&::-webkit-scrollbar]:hidden"
          >
            {isNode && (
              <>
                {bar(
                  up,
                  down,
                  command('Duplicate', 'Duplicate block', <CopyIcon />),
                  remove
                )}
                {bar(more)}
              </>
            )}
            {mode === 'format' && (
              <>
                {bar(<CommentToolbarButton />)}
                {bar(<MobileReactionToolbarButton side={side} />)}
                {React.Children.map(MARKS, (each) => bar(each))}
                {bar(
                  indents,
                  <MarkToolbarButton
                    className={TEXT_BUTTON}
                    plugin={CodePlugin}
                    tooltip="Code"
                  >
                    Code
                  </MarkToolbarButton>,
                  <LinkToolbarButton className={TEXT_BUTTON}>
                    <span className="underline underline-offset-2">Link</span>
                  </LinkToolbarButton>
                )}
                {bar(<InlineEquationToolbarButton />)}
                {bar(
                  <TextColorToolbarButton
                    className={TEXT_BUTTON}
                    isDropdown={false}
                    side={side}
                  >
                    Color
                  </TextColorToolbarButton>
                )}
              </>
            )}
            {mode === 'block' && (
              <>
                {bar(<TurnIntoToolbarButton label="Turn into" side={side} />)}
                {hasPlugin(editor, MentionPlugin) &&
                  bar(command('Mention', 'Mention', <AtSignIcon />, UNTRIED))}
                {bar(<CommentToolbarButton />)}
                {bar(<MobileImageToolbarButton />)}
                {bar(remove)}
                {bar(indents, up, down)}
                {bar(<UndoToolbarButton />, <RedoToolbarButton />)}
                {bar(
                  <TextColorToolbarButton
                    className={`${TEXT_BUTTON} gap-1`}
                    side={side}
                  >
                    Color
                  </TextColorToolbarButton>
                )}
                {bar(more)}
              </>
            )}
          </div>
          {(['left', 'right'] as const).map(
            (edge) =>
              scrollFades[edge] && (
                <div
                  key={edge}
                  aria-hidden="true"
                  className={cn(
                    'pointer-events-none absolute inset-y-0 z-10 w-8 from-popover via-popover/90 to-transparent',
                    edge === 'left'
                      ? 'left-0 bg-linear-to-r'
                      : 'right-0 bg-linear-to-l'
                  )}
                  data-mobile-toolbar-fade={edge}
                />
              )
          )}
        </div>

        {!isNode && (
          <div className="flex shrink-0 items-center border-s border-border/60">
            <ToolbarButton
              aria-label="Dismiss keyboard"
              tooltip="Dismiss keyboard"
              onClick={() => blurEditor(editor)}
            >
              <KeyboardIcon />
            </ToolbarButton>
          </div>
        )}
      </div>

      <InsertBlockSheet open={insertOpen} onOpenChange={setInsertOpen} />
    </>
  );
}

/** One row of selection actions: AI, block type, marks, inserts, collaboration, and an overflow menu. */
export function FloatingToolbarButtons() {
  const editor = useEditor();
  const isKeyboardToolbar = useIsKeyboardToolbar();
  const readOnly = useEditorReadOnly();
  const isPreview = useIsEditorPreviewMode(editor);

  if (isKeyboardToolbar) return <MobileKeyboardToolbarButtons />;
  if (readOnly || isPreview) return <CollaborationToolbarGroup />;

  return (
    <>
      {hasPlugin(editor, 'ai') && (
        <ToolbarGroup>
          <AIToolbarButton
            className="h-7 gap-1.5 px-2 text-[13px] font-medium text-foreground [&_svg]:text-current dark:[&_svg]:text-current"
            tooltip="Ask AI"
          />
        </ToolbarGroup>
      )}
      <ToolbarGroup>
        <TurnIntoToolbarButton />
      </ToolbarGroup>
      <ToolbarGroup>
        {MARKS}
        {mark(CodePlugin, 'Code', <Code2Icon />)}
      </ToolbarGroup>
      <ToolbarGroup>
        <TextColorToolbarButton>
          <BaselineIcon />
        </TextColorToolbarButton>
        <LinkToolbarButton />
        <InlineEquationToolbarButton />
      </ToolbarGroup>
      <CollaborationToolbarGroup />
      <FloatingMoreToolbarButton />
    </>
  );
}

function FloatingMoreMenuItems({ showShortcuts }: { showShortcuts: boolean }) {
  const commands = useBlockCommands('floating');
  const syncReadOnly = useSyncReadOnly();
  const hasComments = hasPlugin(useEditor(), CommentsPlugin);
  const { has } = commands;
  const shared = { commands, parts: PARTS, showShortcuts };

  return (
    <>
      <CommandItems group="clear" {...shared} />
      <CommandItems group="marks" {...shared} />
      {has('align') && has('clear', 'marks') && <DropdownMenuSeparator />}
      <AlignItems commands={commands} />
      {hasComments && !syncReadOnly && (
        <>
          {has('align', 'clear', 'marks') && <DropdownMenuSeparator />}
          <MenuSection label="React">
            <ReactionItems className="size-8" />
          </MenuSection>
        </>
      )}
    </>
  );
}

function FloatingMoreToolbarButton() {
  const editor = useEditor();
  const isKeyboardToolbar = useIsKeyboardToolbar();
  const isCoarsePointer = useCoarsePointer();
  const syncReadOnly = useSyncReadOnly();
  const hasItems =
    (hasPlugin(editor, CommentsPlugin) && !syncReadOnly) ||
    [FormattingPlugin, KbdPlugin, ScriptPlugin, TextAlignPlugin].some(
      (plugin) => hasPlugin(editor, plugin)
    );

  return hasItems ? (
    <ToolbarGroup>
      <MenuButton
        button={{ children: <MoreHorizontalIcon /> }}
        label="More"
        menu={{ className: 'min-w-[200px] flex-col' }}
      >
        <FloatingMoreMenuItems
          showShortcuts={!isKeyboardToolbar && !isCoarsePointer}
        />
      </MenuButton>
    </ToolbarGroup>
  ) : null;
}

export function FloatingToolbarSlot() {
  const guard = useEditorActionGuard();
  const syncReadOnly = useSyncReadOnly();
  const hasComments = useEditorSelector(
    (current) => hasPlugin(current, CommentsPlugin),
    { dependsOn: 'configuration' }
  );

  return (
    <FloatingToolbar
      showInReadOnly={hasComments && (!syncReadOnly || guard !== null)}
    >
      <FloatingToolbarButtons />
    </FloatingToolbar>
  );
}

export const FloatingToolbarPlugin = definePlugin({
  key: 'floatingToolbar',
  build: () => [slotView('afterEditable', FloatingToolbarSlot)],
});

export const FloatingToolbarKit = [FloatingToolbarPlugin] as const;
