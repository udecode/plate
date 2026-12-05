'use client';

import { cn } from 'cn';
import {
  AlignLeftIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  IndentIcon,
  Link2Icon,
  ListOrderedIcon,
  LockIcon,
  LockOpenIcon,
  MessageSquareIcon,
  OutdentIcon,
  PaletteIcon,
  PencilLineIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ScissorsIcon,
  SparklesIcon,
  Trash2Icon,
} from 'lucide-react';
import {
  BaseBlockquotePlugin,
  BaseHeadingPlugin,
  BaseIndentPlugin,
  BaseListPlugin,
  BaseTextAlignPlugin,
  ElementApi,
} from 'platejs';
import { AIPlugin } from 'platejs/ai/react';
import { AuthoredPlugin } from 'platejs/authored';
import { AuthoredReactPlugin } from 'platejs/authored/react';
import { CommentsPlugin } from 'platejs/comments/react';
import { BaseLockPlugin } from 'platejs/lock';
import {
  definePlugin,
  FontBackgroundColorPlugin,
  FontColorPlugin,
  type WrapContentProps,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useSelectionFragmentProp,
} from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/registry/components/editor/context-menu';
import {
  BLOCK_LINK_KEYS,
  type BlockHandleMenuExtension,
  BlockHandleMenuContext,
  BlockMenuFooter,
  BlockMenuHeader,
  BlockMenuSearch,
  BlockMenuSeparator,
  copyBlockLink,
  DndPlugin,
  DUPLICATE_BLOCK_KEYS,
  useBlockMenuMatch,
  useBlockMenuQuery,
} from '@/registry/components/editor/dnd';
import {
  DropdownMenuCheckboxItem,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { useEditorActionGuard } from '@/registry/components/editor/editor';
import {
  BACKGROUND_COLORS,
  TEXT_COLORS,
} from '@/registry/components/editor/font-color-toolbar-button';
import { useCoarsePointer } from '@/registry/components/editor/toolbar-overlay';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';
import {
  getLeafFormat,
  getLeafFormatShortcutKeys,
  getRefusedLeafFormats,
  HEADING_LEAF_FORMATS,
  isWrappedInBlockquote,
  type LeafFormat,
  LIST_LEAF_FORMATS,
  readBlocks,
  setLeafFormat,
  toggleBlockquote,
} from '@/registry/lib/turn-into-block';

const subContentClassName =
  'animate-none! transition-none! data-closed:animate-none! data-open:animate-none! data-[state=closed]:animate-none! data-[state=open]:animate-none!';

const alignItems = [
  { label: 'Default', value: 'default' },
  { label: 'Left', value: 'left' },
  { label: 'Center', value: 'center' },
  { label: 'Right', value: 'right' },
  { label: 'Justify', value: 'justify' },
] as const;

/**
 * The selection's block state both block menus render from. Its action checks
 * are dry runs, so it runs only inside open menu content.
 */
function useBlockMenuState() {
  const editor = useEditor();
  const hasSelection = useEditorSelector(
    (current) => readBlocks(current).length > 0
  );
  const leafValue = useSelectionFragmentProp({
    defaultValue: 'text',
    getProp: (node) =>
      ElementApi.isElement(node) ? getLeafFormat(editor, node) : undefined,
  }) as LeafFormat | undefined;
  const alignValue = useSelectionFragmentProp({
    getProp: (node) =>
      ElementApi.isElement(node) ? (node.textAlign ?? 'default') : undefined,
  });
  const quoteActive = useEditorSelector((current) =>
    isWrappedInBlockquote(current, readBlocks(current))
  );
  const numberedActive = useEditorSelector((current) => {
    const list = current.plugin(BaseListPlugin);

    return (
      list.installed &&
      readBlocks(current).length > 0 &&
      list.read.isActive({ type: 'numbered' })
    );
  });
  // A lock on the blocks, an ancestor or a descendant blocks editing them.
  const locked = useEditorSelector((current) => {
    const lock = current.plugin(BaseLockPlugin);

    return (
      lock.installed &&
      readBlocks(current).length > 0 &&
      lock.read.containsLocked()
    );
  });
  const can = useEditorSelector(
    (current) => {
      const blocks = readBlocks(current).length > 0;
      const indent = current.plugin(BaseIndentPlugin).installed;
      const list = current.plugin(BaseListPlugin);

      return {
        duplicate:
          blocks &&
          current.can((tx) => {
            tx.blocks.duplicate();
          }),
        indent:
          blocks &&
          indent &&
          current.can((tx) => {
            tx.plugin(BaseIndentPlugin).increase();
          }),
        continueNumbering:
          blocks &&
          list.installed &&
          list.read.isActive({ type: 'numbered' }) &&
          current.can((tx) => {
            tx.plugin(BaseListPlugin).continue();
          }),
        restartNumbering:
          blocks &&
          list.installed &&
          list.read.isActive({ type: 'numbered' }) &&
          current.can((tx) => {
            tx.plugin(BaseListPlugin).restart();
          }),
        outdent:
          blocks &&
          indent &&
          current.can((tx) => {
            tx.plugin(BaseIndentPlugin).decrease();
          }),
        remove:
          blocks &&
          current.can((tx) => {
            tx.nodes.remove();
          }),
      };
    },
    {
      equalityFn: (a, b) =>
        a.continueNumbering === b.continueNumbering &&
        a.duplicate === b.duplicate &&
        a.indent === b.indent &&
        a.restartNumbering === b.restartNumbering &&
        a.outdent === b.outdent &&
        a.remove === b.remove,
    }
  );
  const leafItems = [
    {
      label: 'Text',
      value: 'text' as const,
      onSelect: () => setLeafFormat(editor, 'text'),
    },
    ...(editor.plugin(BaseHeadingPlugin).installed
      ? HEADING_LEAF_FORMATS.slice(0, 3).map(([value, label]) => ({
          label,
          value,
          onSelect: () => setLeafFormat(editor, value),
        }))
      : []),
    ...(editor.plugin(BaseListPlugin).installed
      ? LIST_LEAF_FORMATS.map(([value, label]) => ({
          label,
          value,
          onSelect: () => setLeafFormat(editor, value),
        }))
      : []),
  ];

  return {
    alignInstalled: editor.plugin(BaseTextAlignPlugin).installed,
    alignValue,
    can,
    editable: hasSelection && !locked,
    hasSelection,
    indentInstalled: editor.plugin(BaseIndentPlugin).installed,
    leafItems,
    leafValue,
    numberedActive,
    quoteActive,
    quoteInstalled: editor.plugin(BaseBlockquotePlugin).installed,
  };
}

type BlockMenuState = ReturnType<typeof useBlockMenuState>;

/** The menu primitives a block menu renders with: context menu or dropdown. */
type MenuParts = {
  CheckboxItem: React.ComponentType<{
    'aria-keyshortcuts'?: string;
    checked: boolean;
    children: React.ReactNode;
    disabled?: boolean;
    onSelect: () => void;
  }>;
  Group: React.ComponentType<{ children: React.ReactNode }>;
  Item: React.ComponentType<{
    'aria-keyshortcuts'?: string;
    children: React.ReactNode;
    disabled?: boolean;
    finalFocus?: () => void;
    onSelect?: () => void;
  }>;
  RadioGroup: React.ComponentType<{
    children: React.ReactNode;
    value: string;
    onValueChange: (value: string) => void;
  }>;
  RadioItem: React.ComponentType<{
    'aria-keyshortcuts'?: string;
    children: React.ReactNode;
    disabled?: boolean;
    value: string;
  }>;
  Separator: React.ComponentType;
  Shortcut: React.ComponentType<{ children: React.ReactNode }>;
  Sub: React.ComponentType<{ children: React.ReactNode }>;
  SubContent: React.ComponentType<{
    children: React.ReactNode;
    className?: string;
  }>;
  SubTrigger: React.ComponentType<{
    children: React.ReactNode;
    disabled?: boolean;
  }>;
};

function ContextMenuBlockSeparator() {
  return useBlockMenuQuery() ? null : <ContextMenuSeparator />;
}

const contextMenuParts: MenuParts = {
  CheckboxItem: ContextMenuCheckboxItem,
  Group: ContextMenuGroup,
  Item: ContextMenuItem,
  RadioGroup: ContextMenuRadioGroup,
  RadioItem: ContextMenuRadioItem,
  Separator: ContextMenuBlockSeparator,
  Shortcut: ContextMenuShortcut,
  Sub: ContextMenuSub,
  SubContent: ContextMenuSubContent,
  SubTrigger: ContextMenuSubTrigger,
};

const dropdownMenuParts: MenuParts = {
  CheckboxItem: DropdownMenuCheckboxItem,
  Group: DropdownMenuGroup,
  Item: DropdownMenuItem,
  RadioGroup: DropdownMenuRadioGroup,
  RadioItem: DropdownMenuRadioItem,
  Separator: BlockMenuSeparator,
  Shortcut: DropdownMenuShortcut,
  Sub: DropdownMenuSub,
  SubContent: DropdownMenuSubContent,
  SubTrigger: DropdownMenuSubTrigger,
};

// Rendered only while the Turn into submenu is open, so its dry runs cost
// nothing on each edit.
function TurnIntoSubContent({
  parts: { CheckboxItem, RadioGroup, RadioItem, Shortcut },
  state,
}: {
  parts: MenuParts;
  state: BlockMenuState;
}) {
  const editor = useEditor();
  const formatShortcut = useFormatShortcut();
  const refused = useEditorSelector((current) =>
    getRefusedLeafFormats(
      current,
      state.leafItems.map((item) => item.value)
    )
  );
  const quoteRefused = useEditorSelector(
    (current) =>
      state.quoteInstalled &&
      !current.can((tx) => tx.plugin(BaseBlockquotePlugin).toggle())
  );
  const quote = editor.plugin(BaseBlockquotePlugin);
  const quoteShortcut = formatShortcut(
    quote.installed ? quote.shortcuts.toggle?.keys : undefined
  );

  return (
    <>
      <RadioGroup
        value={state.leafValue ?? ''}
        onValueChange={(value) => {
          state.leafItems
            .find((candidate) => candidate.value === value)
            ?.onSelect();
        }}
      >
        {state.leafItems.map((item) => {
          const shortcut = formatShortcut(
            getLeafFormatShortcutKeys(editor, item.value)
          );

          return (
            <RadioItem
              key={item.value}
              aria-keyshortcuts={shortcut?.ariaKeyShortcuts}
              disabled={refused.includes(item.value)}
              value={item.value}
            >
              {item.label}
              {shortcut && (
                <Shortcut aria-hidden="true">{shortcut.label}</Shortcut>
              )}
            </RadioItem>
          );
        })}
      </RadioGroup>

      {state.quoteInstalled && (
        <CheckboxItem
          aria-keyshortcuts={quoteShortcut?.ariaKeyShortcuts}
          checked={state.quoteActive}
          disabled={quoteRefused}
          onSelect={() => {
            if (
              !quote.installed ||
              !readBlocks(editor).length ||
              editor.read.view.isReadOnly()
            ) {
              return;
            }

            toggleBlockquote(editor);
          }}
        >
          Blockquote
          {quoteShortcut && (
            <Shortcut aria-hidden="true">{quoteShortcut.label}</Shortcut>
          )}
        </CheckboxItem>
      )}
    </>
  );
}

function TurnIntoItems({
  parts,
  state,
}: {
  parts: MenuParts;
  state: BlockMenuState;
}) {
  const { Sub, SubContent, SubTrigger } = parts;
  const visible = useBlockMenuMatch(
    'Turn into',
    'Blockquote',
    ...state.leafItems.map((item) => item.label)
  );

  if (!visible) return null;

  return (
    <Sub>
      <SubTrigger disabled={!state.editable}>
        <RefreshCwIcon />
        Turn into
      </SubTrigger>
      <SubContent className={cn('w-48', subContentClassName)}>
        <TurnIntoSubContent parts={parts} state={state} />
      </SubContent>
    </Sub>
  );
}

function MenuMatch({
  children,
  terms,
}: {
  children: React.ReactNode;
  terms: readonly string[];
}) {
  return useBlockMenuMatch(...terms) ? children : null;
}

function ColorSwatch({
  background,
  color,
}: {
  background?: string;
  color?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className="me-0.5 flex size-[22px] shrink-0 items-center justify-center rounded-md border border-border/80 text-[13px] leading-none font-medium"
      style={{ backgroundColor: background, color }}
    >
      A
    </span>
  );
}

// Rendered only while its menu is open. Colors apply as marks across every
// selected block.
function ColorItems({
  parts: { Item, Sub, SubContent, SubTrigger },
  state,
}: {
  parts: MenuParts;
  state: BlockMenuState;
}) {
  const editor = useEditor();
  const textInstalled = editor.plugin(FontColorPlugin).installed;
  const backgroundInstalled = editor.plugin(
    FontBackgroundColorPlugin
  ).installed;
  const visible = useBlockMenuMatch(
    'Color',
    'Background',
    ...TEXT_COLORS.map((color) => color.name)
  );

  if ((!textInstalled && !backgroundInstalled) || !visible) return null;

  const writable = () =>
    readBlocks(editor).length > 0 && !editor.read.view.isReadOnly();
  const setText = (value?: string) => {
    const font = editor.plugin(FontColorPlugin);

    if (!font.installed || !writable()) return;
    if (value) font.update.set(value);
    else font.update.clear();
  };
  const setBackground = (value?: string) => {
    const background = editor.plugin(FontBackgroundColorPlugin);

    if (!background.installed || !writable()) return;
    if (value) background.update.set(value);
    else background.update.clear();
  };

  return (
    <Sub>
      <SubTrigger disabled={!state.editable}>
        <PaletteIcon />
        Color
      </SubTrigger>
      <SubContent
        className={cn(
          'max-h-[340px] w-[228px] overflow-y-auto',
          subContentClassName
        )}
      >
        {textInstalled && (
          <>
            <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground select-none">
              Text color
            </div>
            <Item onSelect={() => setText()}>
              <ColorSwatch />
              Default
            </Item>
            {TEXT_COLORS.map(({ name, value }) => (
              <Item key={name} onSelect={() => setText(value)}>
                <ColorSwatch color={value} />
                {name}
              </Item>
            ))}
          </>
        )}
        {backgroundInstalled && (
          <>
            <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground select-none">
              Background color
            </div>
            <Item onSelect={() => setBackground()}>
              <ColorSwatch />
              Default background
            </Item>
            {BACKGROUND_COLORS.map(({ name, value }) => (
              <Item key={name} onSelect={() => setBackground(value)}>
                <ColorSwatch background={value} />
                {name}
              </Item>
            ))}
          </>
        )}
      </SubContent>
    </Sub>
  );
}

// Mirrors the suggestion toolbar button: hidden where the user cannot propose.
function SuggestEditsItem({ Item }: { Item: MenuParts['Item'] }) {
  const editor = useEditor();
  const guard = useEditorActionGuard();
  const readOnly = useEditorReadOnly();
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const view = useEditorSelector(
    (current) => current.plugin(AuthoredPlugin).read.view(),
    { dependsOn: 'authored' }
  );
  const viewing = useEditorSelector(
    (current) => current.read.view.isViewing(),
    { dependsOn: 'readOnly' }
  );
  const visible = useBlockMenuMatch(
    'Suggest edits',
    'Suggesting',
    'Stop suggesting'
  );
  const syncReadOnly =
    syncApi !== null &&
    (syncStatus.connection === 'stopped' || syncStatus.access === 'read');

  if (!visible || readOnly || viewing || syncReadOnly || !('intent' in view)) {
    return null;
  }

  const isSuggesting = view.intent === 'propose';
  const lockedSuggesting =
    syncApi !== null && syncStatus.access === 'suggest' && isSuggesting;

  return (
    <Item
      disabled={lockedSuggesting}
      finalFocus={() => {
        editor.api.dom.focus();

        if (guard && !guard('suggestion')) return;

        editor
          .plugin(AuthoredPlugin)
          .api.setView({ intent: isSuggesting ? 'edit' : 'propose' });
      }}
    >
      <PencilLineIcon />
      {isSuggesting ? 'Stop suggesting' : 'Suggest edits'}
    </Item>
  );
}

function ActionItems({
  parts: { Item, Separator, Shortcut },
  state,
}: {
  parts: MenuParts;
  state: BlockMenuState;
}) {
  const editor = useEditor();
  const guard = useEditorActionGuard();
  const formatShortcut = useFormatShortcut();
  const comments = editor.plugin(CommentsPlugin);
  const ai = editor.plugin(AIPlugin);
  const authoredInstalled = editor.plugin(AuthoredReactPlugin).installed;
  const commentShortcut = formatShortcut(
    comments.installed ? comments.shortcuts.comment?.keys : undefined
  );
  const aiShortcut = formatShortcut(
    ai.installed ? ai.shortcuts.show?.keys : undefined
  );

  return (
    <>
      {(comments.installed || authoredInstalled || ai.installed) && (
        <Separator />
      )}
      {comments.installed && (
        <MenuMatch terms={['Comment']}>
          <Item
            aria-keyshortcuts={commentShortcut?.ariaKeyShortcuts}
            disabled={!state.hasSelection}
            finalFocus={() => {
              editor.api.dom.focus();

              if (guard && !guard('comment')) return;

              editor.plugin(CommentsPlugin).api.begin();
            }}
          >
            <MessageSquareIcon />
            Comment
            {commentShortcut && (
              <Shortcut aria-hidden="true">{commentShortcut.label}</Shortcut>
            )}
          </Item>
        </MenuMatch>
      )}
      {authoredInstalled && <SuggestEditsItem Item={Item} />}
      {ai.installed && (
        <MenuMatch terms={['Ask AI']}>
          <Item
            aria-keyshortcuts={aiShortcut?.ariaKeyShortcuts}
            disabled={!state.hasSelection || !state.editable}
            finalFocus={() => {
              editor.api.dom.focus();

              const current = editor.plugin(AIPlugin);

              if (
                !current.installed ||
                editor.read.view.isReadOnly() ||
                (guard && !guard('ai'))
              ) {
                return;
              }

              current.api.show();
            }}
          >
            <SparklesIcon />
            Ask AI
            {aiShortcut && (
              <Shortcut aria-hidden="true">{aiShortcut.label}</Shortcut>
            )}
          </Item>
        </MenuMatch>
      )}
    </>
  );
}

function FormatItems({
  parts: { Group, Item, RadioGroup, RadioItem, Sub, SubContent, SubTrigger },
  state,
}: {
  parts: MenuParts;
  state: BlockMenuState;
}) {
  const editor = useEditor();

  if (
    !state.indentInstalled &&
    !state.alignInstalled &&
    !state.numberedActive
  ) {
    return null;
  }

  return (
    <Group>
      {state.alignInstalled && (
        <MenuMatch terms={['Align', ...alignItems.map((item) => item.label)]}>
          <Sub>
            <SubTrigger disabled={!state.editable}>
              <AlignLeftIcon />
              Align
            </SubTrigger>
            <SubContent className={cn('w-48', subContentClassName)}>
              <RadioGroup
                value={
                  alignItems.find((item) => item.value === state.alignValue)
                    ?.value ?? ''
                }
                onValueChange={(value) => {
                  const textAlign = editor.plugin(BaseTextAlignPlugin);
                  const item = alignItems.find(
                    (candidate) => candidate.value === value
                  );

                  if (
                    !item ||
                    !textAlign.installed ||
                    !readBlocks(editor).length ||
                    editor.read.view.isReadOnly()
                  ) {
                    return;
                  }

                  if (item.value === 'default') textAlign.update.clear();
                  else textAlign.update.set(item.value);
                }}
              >
                {alignItems.map((item) => (
                  <RadioItem key={item.value} value={item.value}>
                    {item.label}
                  </RadioItem>
                ))}
              </RadioGroup>
            </SubContent>
          </Sub>
        </MenuMatch>
      )}

      {state.indentInstalled && (
        <>
          <MenuMatch terms={['Indent']}>
            <Item
              disabled={!state.can.indent}
              onSelect={() => {
                const indent = editor.plugin(BaseIndentPlugin);

                if (
                  !indent.installed ||
                  !readBlocks(editor).length ||
                  editor.read.view.isReadOnly()
                ) {
                  return;
                }

                indent.update.increase();
              }}
            >
              <IndentIcon className="[&:dir(rtl)]:-scale-x-100" />
              Indent
            </Item>
          </MenuMatch>
          <MenuMatch terms={['Outdent']}>
            <Item
              disabled={!state.can.outdent}
              onSelect={() => {
                const indent = editor.plugin(BaseIndentPlugin);

                if (
                  !indent.installed ||
                  !readBlocks(editor).length ||
                  editor.read.view.isReadOnly()
                ) {
                  return;
                }

                indent.update.decrease();
              }}
            >
              <OutdentIcon className="[&:dir(rtl)]:-scale-x-100" />
              Outdent
            </Item>
          </MenuMatch>
        </>
      )}

      {state.numberedActive && (
        <>
          <MenuMatch terms={['Restart numbering']}>
            <Item
              disabled={!state.can.restartNumbering}
              onSelect={() => {
                const list = editor.plugin(BaseListPlugin);

                if (!list.installed || editor.read.view.isReadOnly()) return;

                list.update.restart();
              }}
            >
              <RotateCcwIcon />
              Restart numbering
            </Item>
          </MenuMatch>
          <MenuMatch terms={['Continue numbering']}>
            <Item
              disabled={!state.can.continueNumbering}
              onSelect={() => {
                const list = editor.plugin(BaseListPlugin);

                if (!list.installed || editor.read.view.isReadOnly()) return;

                list.update.continue();
              }}
            >
              <ListOrderedIcon />
              Continue numbering
            </Item>
          </MenuMatch>
        </>
      )}
    </Group>
  );
}

// Rendered only while the context menu is open, so the dry runs cost nothing
// on each edit.
function MoveItems({ editable }: { editable: boolean }) {
  const editor = useEditor();
  const admits = (to: 'next' | 'previous') =>
    editable && editor.read.transfer.check({ to }).admitted;

  return (
    <>
      <MenuMatch terms={['Move up']}>
        <ContextMenuItem
          disabled={!admits('previous')}
          onSelect={() => {
            editor.api.transfer.move({ announce: 'Moved up', to: 'previous' });
          }}
        >
          <ArrowUpIcon />
          Move up
        </ContextMenuItem>
      </MenuMatch>
      <MenuMatch terms={['Move down']}>
        <ContextMenuItem
          disabled={!admits('next')}
          onSelect={() => {
            editor.api.transfer.move({ announce: 'Moved down', to: 'next' });
          }}
        >
          <ArrowDownIcon />
          Move down
        </ContextMenuItem>
      </MenuMatch>
    </>
  );
}

// The block handle menu's extra items. The handle has already selected its
// blocks, so they act on the selection like the context menu. Each slot is
// rendered only while the menu is open.
function BlockHandleMenuStart() {
  const state = useBlockMenuState();

  return (
    <>
      <DropdownMenuGroup>
        <TurnIntoItems parts={dropdownMenuParts} state={state} />
        <ColorItems parts={dropdownMenuParts} state={state} />
      </DropdownMenuGroup>
      <BlockMenuSeparator />
    </>
  );
}

function BlockHandleMenuActions() {
  const state = useBlockMenuState();

  return <ActionItems parts={dropdownMenuParts} state={state} />;
}

function BlockHandleMenuEnd() {
  const state = useBlockMenuState();

  return (
    <>
      {(state.indentInstalled ||
        state.alignInstalled ||
        state.numberedActive) && <BlockMenuSeparator />}
      <FormatItems parts={dropdownMenuParts} state={state} />
    </>
  );
}

// One value for every render, so providing it re-renders no block handle.
const blockHandleMenuExtension: BlockHandleMenuExtension = {
  actions: <BlockHandleMenuActions />,
  end: <BlockHandleMenuEnd />,
  start: <BlockHandleMenuStart />,
};

function resolveEventElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== 'object' || !('nodeType' in target)) {
    return null;
  }

  const node = target as Node;

  if (node.nodeType === 1) return node as Element;

  return node.parentElement;
}

export function BlockContextMenu({ children }: WrapContentProps) {
  const editor = useEditor();
  const nativeContextMenuRef = React.useRef<boolean | null>(null);
  const isTouch = useCoarsePointer(editor.api.dom.resolveWindow()?.document);
  const readOnly = useEditorReadOnly();

  const shouldKeepNativeContextMenu = (target: Element) => {
    if (target.closest('[data-board]')) return true;

    const openAttr = target
      .closest('[data-editor-open-context-menu]')
      ?.getAttribute('data-editor-open-context-menu');

    if (
      isTouch ||
      readOnly ||
      target.closest('[data-editor-prevent-deselect]') ||
      openAttr === 'true'
    ) {
      return false;
    }

    const selectable = target.closest<HTMLElement>(
      '[data-editor-node="element"]'
    );
    const node = selectable ? editor.api.dom.resolveNode(selectable) : null;

    return (
      ElementApi.isElement(node) &&
      !editor.read.schema.isVoid(node) &&
      editor.read.selection.nodeMode() === null &&
      editor.read.selection.intersects(node) &&
      (editor.read.selection.isExpanded() || editor.api.dom.isFocused())
    );
  };

  return (
    <ContextMenu disabled={isTouch || readOnly} modal={false}>
      <ContextMenuTrigger
        onContextMenu={(event) => {
          if (isTouch) return;

          const target = resolveEventElement(event.target);
          const openAttr = target
            ?.closest('[data-editor-open-context-menu]')
            ?.getAttribute('data-editor-open-context-menu');
          const disabled =
            (target as HTMLElement | null)?.dataset?.editor === 'true' ||
            readOnly ||
            openAttr === 'false';

          if (disabled) {
            event.preventDefault();
            return;
          }

          if (target?.closest('[data-editor-prevent-deselect]')) {
            return;
          }

          const selectable = target?.closest<HTMLElement>(
            '[data-editor-node="element"]'
          );
          const node = selectable
            ? editor.api.dom.resolveNode(selectable)
            : null;

          if (
            ElementApi.isElement(node) &&
            (editor.read.selection.nodeMode() === 'object' ||
              !editor.read.selection.contains(node))
          ) {
            editor.update.selection.setNodes([node]);
          }
        }}
      >
        <div className="w-full">
          <div
            className="w-full"
            onContextMenu={(event) => {
              const target = resolveEventElement(event.target);
              const keepNative =
                nativeContextMenuRef.current ??
                (target ? shouldKeepNativeContextMenu(target) : false);

              nativeContextMenuRef.current = null;

              if (keepNative) {
                event.stopPropagation();
              }
            }}
            onMouseDownCapture={(event) => {
              if (
                event.button !== 2 &&
                !(event.button === 0 && event.ctrlKey)
              ) {
                nativeContextMenuRef.current = null;
                return;
              }

              const target = resolveEventElement(event.target);

              // Snapshot before Plite's capture mousedown moves the caret into
              // an unselected right-clicked block.
              nativeContextMenuRef.current = target
                ? shouldKeepNativeContextMenu(target)
                : false;
            }}
          >
            <BlockHandleMenuContext value={blockHandleMenuExtension}>
              {children}
            </BlockHandleMenuContext>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        className="flex max-h-[min(78dvh,640px)] w-[256px] max-w-[calc(100vw-16px)] animate-none! flex-col overflow-hidden rounded-xl border border-border/80 p-1 shadow-[0_12px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-1px_rgba(0,0,0,0.06)] transition-none! data-[state=closed]:animate-none! data-[state=open]:animate-none! dark:shadow-[0_12px_28px_-6px_rgba(0,0,0,0.45)] data-open:animate-none! data-closed:animate-none! [&_[role^=menuitem]]:h-7 [&_[role^=menuitem]]:gap-2 [&_[role^=menuitem]]:py-0 [&_svg:not([class*=size-])]:size-4"
        data-editor-keep-selection-visible=""
        onFinalFocus={(event) => {
          event.preventDefault();
          editor.api.dom.focus();
        }}
      >
        <BlockContextMenuItems />
      </ContextMenuContent>
    </ContextMenu>
  );
}

// Rendered only while the context menu is open, so its selectors and dry runs
// cost nothing on each edit.
function BlockContextMenuItems() {
  const editor = useEditor();
  const state = useBlockMenuState();
  const { can, editable, hasSelection } = state;
  const lockInstalled = editor.plugin(BaseLockPlugin).installed;
  const selectionLock = useEditorSelector(
    (current) => {
      const lock = current.plugin(BaseLockPlugin);
      const blocks = readBlocks(current);

      if (!lock.installed || blocks.length === 0) {
        return {
          canToggle: false,
          isSelectionAllLocked: false,
          isSelectionOwnLocked: false,
        };
      }

      const isSelectionOwnLocked = lock.read.isOwnLocked();

      return {
        canToggle: current.can((tx) => {
          if (isSelectionOwnLocked) tx.plugin(BaseLockPlugin).unlock();
          else tx.plugin(BaseLockPlugin).lock();
        }),
        isSelectionAllLocked: blocks.every(([, path]) =>
          lock.read.isLocked(path)
        ),
        isSelectionOwnLocked,
      };
    },
    {
      equalityFn: (a, b) =>
        a.canToggle === b.canToggle &&
        a.isSelectionAllLocked === b.isSelectionAllLocked &&
        a.isSelectionOwnLocked === b.isSelectionOwnLocked,
    }
  );
  const { canToggle, isSelectionAllLocked, isSelectionOwnLocked } =
    selectionLock;
  const formatShortcut = useFormatShortcut();
  // The hotkeys are DndPlugin's, so they show only where it binds them.
  const dndInstalled = editor.plugin(DndPlugin).installed;
  const linkShortcut = formatShortcut(
    dndInstalled ? BLOCK_LINK_KEYS : undefined
  );
  const duplicateShortcut = formatShortcut(
    dndInstalled ? DUPLICATE_BLOCK_KEYS : undefined
  );

  return (
    <BlockMenuSearch footer={<BlockMenuFooter />}>
      <BlockMenuHeader />
      <ContextMenuGroup>
        <TurnIntoItems parts={contextMenuParts} state={state} />
        <ColorItems parts={contextMenuParts} state={state} />
      </ContextMenuGroup>
      <ContextMenuBlockSeparator />

      <ContextMenuGroup>
        <MenuMatch terms={['Copy link to block']}>
          <ContextMenuItem
            aria-keyshortcuts={linkShortcut?.ariaKeyShortcuts}
            disabled={!hasSelection}
            onSelect={() => {
              const block = readBlocks(editor)[0]?.[0];

              if (ElementApi.isElement(block)) {
                void copyBlockLink(editor, block);
              }
            }}
          >
            <Link2Icon />
            Copy link to block
            {linkShortcut && (
              <ContextMenuShortcut aria-hidden="true">
                {linkShortcut.label}
              </ContextMenuShortcut>
            )}
          </ContextMenuItem>
        </MenuMatch>
        <MenuMatch terms={['Duplicate']}>
          <ContextMenuItem
            aria-keyshortcuts={duplicateShortcut?.ariaKeyShortcuts}
            disabled={!can.duplicate}
            onSelect={() => {
              if (editor.read.view.isReadOnly()) return;

              editor.update((tx) => {
                tx.blocks.duplicate();
              });
            }}
          >
            <CopyIcon />
            Duplicate
            {duplicateShortcut && (
              <ContextMenuShortcut aria-hidden="true">
                {duplicateShortcut.label}
              </ContextMenuShortcut>
            )}
          </ContextMenuItem>
        </MenuMatch>
        <MenuMatch terms={['Delete']}>
          <ContextMenuItem
            disabled={!can.remove}
            onSelect={() => {
              if (editor.read.view.isReadOnly()) return;

              editor.update.nodes.remove();
            }}
          >
            <Trash2Icon />
            Delete
            <ContextMenuShortcut aria-hidden="true">Del</ContextMenuShortcut>
          </ContextMenuItem>
        </MenuMatch>
      </ContextMenuGroup>

      <ActionItems parts={contextMenuParts} state={state} />
      <ContextMenuBlockSeparator />
      <ContextMenuGroup>
        <MoveItems editable={editable} />
      </ContextMenuGroup>

      {(state.indentInstalled ||
        state.alignInstalled ||
        state.numberedActive) && <ContextMenuBlockSeparator />}
      <FormatItems parts={contextMenuParts} state={state} />
      <ContextMenuBlockSeparator />

      <ContextMenuGroup>
        <MenuMatch terms={['Cut']}>
          <ContextMenuItem
            disabled={!can.remove}
            onSelect={() => {
              if (editor.read.view.isReadOnly()) return;

              void editor.api.dom.clipboard.cut({
                at: editor.read.transfer.nodes(),
              });
            }}
          >
            <ScissorsIcon />
            Cut
          </ContextMenuItem>
        </MenuMatch>
        {lockInstalled && (
          <MenuMatch terms={['Lock block', 'Unlock block']}>
            <ContextMenuItem
              disabled={
                !hasSelection ||
                !canToggle ||
                (isSelectionAllLocked && !isSelectionOwnLocked)
              }
              onSelect={() => {
                if (editor.read.view.isReadOnly()) return;

                editor.update((tx) => {
                  const lock = tx.plugin(BaseLockPlugin);

                  if (isSelectionOwnLocked) lock.unlock();
                  else lock.lock();
                });
              }}
            >
              {isSelectionOwnLocked ? <LockOpenIcon /> : <LockIcon />}
              {isSelectionOwnLocked
                ? 'Unlock block'
                : isSelectionAllLocked
                  ? 'Locked by parent'
                  : 'Lock block'}
            </ContextMenuItem>
          </MenuMatch>
        )}
      </ContextMenuGroup>
    </BlockMenuSearch>
  );
}

export const BlockMenuKit = [
  definePlugin('blockMenuUi', {
    slots: { wrapContent: BlockContextMenu },
  }),
];
