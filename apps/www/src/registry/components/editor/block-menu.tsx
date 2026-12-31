'use client';

import { cn } from 'cn';
import {
  Link2Icon,
  MessageSquareIcon,
  MessagesSquareIcon,
  PaletteIcon,
  PencilLineIcon,
  RefreshCwIcon,
} from 'lucide-react';
import {
  type Block,
  blockOf,
  definePlugin,
  elementOf as blockElementOf,
  ends,
  hasPlugin,
  isCollapsed,
  pluginShortcuts,
  rangeOf,
  select,
  selectionOf,
  widthOf,
} from 'platejs';
import { commentsBegin } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  focusEditor,
  getActiveElement,
  isEditorFocused,
  mountedOf,
  resolveWindow,
} from 'platejs/dom';
import {
  slotView,
  type SlotProps,
  useActiveRoot,
  useEditor,
  useEditorReadOnly,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import { serializeAIVisibleMarkdown } from '@/registry/components/editor/ai-lens';
import { useWorkspaceAiHandoff } from '@/registry/components/editor/ai-models';
import {
  type CommandChoiceParts,
  CommandItems,
  useBlockCommands,
} from '@/registry/components/editor/block-commands';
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
  BlockMenuLayout,
  type BlockMenuParts,
  BlockMenuQuickAction,
  BlockMenuQuickActions,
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
import { useEditorActionGuard } from '@/registry/components/editor/editor-action-guard';
import { ScrollableMenuArea } from '@/registry/components/editor/font-color-toolbar-button';
import { elementOf } from '@/registry/components/editor/overlay-host';
import { SuggestEdits } from '@/registry/components/editor/suggestion-toolbar-button';
import { useCoarsePointer } from '@/registry/components/editor/toolbar-overlay';
import { readBlocks } from '@/registry/lib/turn-into-block';

const subContentClassName =
  'rounded-xl border border-border/80 p-1 shadow-md animate-none! transition-none! data-closed:animate-none! data-open:animate-none! data-[state=closed]:animate-none! data-[state=open]:animate-none! [&_[role^=menuitem]]:h-7 [&_[role^=menuitem]]:gap-2 [&_[role^=menuitem]]:py-0 [&_svg:not([class*=size-])]:size-4';

/** The menu primitives a block menu renders with: context menu or dropdown. */
type MenuParts = BlockMenuParts &
  CommandChoiceParts & { Separator: React.ComponentType };

function ContextMenuBlockSeparator() {
  return useBlockMenuQuery() ? null : <ContextMenuSeparator />;
}

const contextMenuParts: MenuParts = {
  CheckboxItem: ContextMenuCheckboxItem,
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
  Item: DropdownMenuItem,
  RadioGroup: DropdownMenuRadioGroup,
  RadioItem: DropdownMenuRadioItem,
  Separator: BlockMenuSeparator,
  Shortcut: DropdownMenuShortcut,
  Sub: DropdownMenuSub,
  SubContent: DropdownMenuSubContent,
  SubTrigger: DropdownMenuSubTrigger,
};

/** The commands of a menu for the search in it. Call it only in an open menu, because it tries each command. */
const useMenuCommands = (menu?: string) =>
  useBlockCommands('context', { menu, query: useBlockMenuQuery() });

// Rendered only while the submenu is open or the search filters, so its dry
// runs cost nothing on each edit.
function TurnIntoList({ parts }: { parts: MenuParts }) {
  const commands = useMenuCommands('turn-into');
  const choices = commands.query ? {} : ({ one: 'one', many: 'many' } as const);

  return (
    <>
      <CommandItems
        choices={choices.one}
        commands={commands}
        group="format"
        parts={parts}
      />
      <CommandItems
        choices={choices.many}
        commands={commands}
        group="quote"
        parts={parts}
      />
    </>
  );
}

function TurnIntoItems({
  isEditable,
  parts,
}: {
  isEditable: boolean;
  parts: MenuParts;
}) {
  const { Sub, SubContent, SubTrigger } = parts;
  const list = <TurnIntoList parts={parts} />;

  return useBlockMenuQuery() ? (
    list
  ) : (
    <Sub>
      <SubTrigger disabled={!isEditable}>
        <RefreshCwIcon />
        Turn into
      </SubTrigger>
      <SubContent className={cn('w-48', subContentClassName)}>
        {list}
      </SubContent>
    </Sub>
  );
}

function ColorItems({ parts }: { parts: MenuParts }) {
  const { Sub, SubContent, SubTrigger } = parts;
  const query = useBlockMenuQuery();
  const commands = useMenuCommands('color');
  const text = <CommandItems commands={commands} group="text" parts={parts} />;
  const background = (
    <CommandItems commands={commands} group="background" parts={parts} />
  );

  if (query) {
    return (
      <>
        {text}
        {background}
      </>
    );
  }

  return commands.rows.length > 0 ? (
    <Sub>
      <SubTrigger disabled={!commands.isEditable}>
        <PaletteIcon />
        Color
      </SubTrigger>
      <SubContent
        className={cn(
          'flex w-[228px] flex-col overflow-hidden',
          subContentClassName
        )}
      >
        <ScrollableMenuArea>
          {commands.has('text') && <MenuLabel>Text color</MenuLabel>}
          {text}
          {commands.has('text') && commands.has('background') && (
            <div
              aria-hidden="true"
              className="mx-1.5 my-1 h-px bg-border/80"
              role="separator"
            />
          )}
          {commands.has('background') && (
            <MenuLabel>Background color</MenuLabel>
          )}
          {background}
        </ScrollableMenuArea>
      </SubContent>
    </Sub>
  ) : null;
}

function MenuLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-2 py-1 text-xs font-medium text-muted-foreground select-none">
      {children}
    </div>
  );
}

// Alignment stays a flat radio group so it never opens a third menu level.
function LayoutItems({ parts }: { parts: MenuParts }) {
  const commands = useMenuCommands('layout');
  const { Separator } = parts;
  const hasAlign = commands.has('align');
  const hasIndent = commands.has('indent', 'numbering');

  return (
    <>
      {(hasAlign || hasIndent) && <Separator />}
      {!commands.query && hasAlign && <MenuLabel>Align</MenuLabel>}
      <CommandItems
        choices="one"
        commands={commands}
        group="align"
        parts={parts}
      />
      {hasAlign && hasIndent && <Separator />}
      <CommandItems commands={commands} group="indent" parts={parts} />
      <CommandItems commands={commands} group="numbering" parts={parts} />
    </>
  );
}

function SuggestEditsItem({ Item }: { Item: MenuParts['Item'] }) {
  const editor = useEditor();
  const visible = useBlockMenuMatch(
    'Suggest edits',
    'Suggesting',
    'Stop suggesting'
  );

  return visible ? (
    <SuggestEdits>
      {({ disabled, isSuggesting, toggle }) => (
        <Item
          disabled={disabled}
          finalFocus={() => {
            focusEditor(editor);
            toggle();
          }}
        >
          <PencilLineIcon />
          {isSuggesting ? 'Stop suggesting' : 'Suggest edits'}
        </Item>
      )}
    </SuggestEdits>
  ) : null;
}

// These open something of their own, so they act once the menu has moved
// focus back.
function QuickActionItems({ parts }: { parts: MenuParts }) {
  const editor = useEditor();
  const guard = useEditorActionGuard();
  const handoff = useWorkspaceAiHandoff();
  const { hasBlocks, rows, run } = useMenuCommands();
  const ai = rows.find(({ def }) => def.id === 'Ask AI');

  return (
    <>
      {hasPlugin(editor, CommentsPlugin) && (
        <BlockMenuQuickAction
          disabled={!hasBlocks}
          finalFocus={() => {
            focusEditor(editor);

            if (!guard || guard('comment')) commentsBegin(editor);
          }}
          icon={<MessageSquareIcon />}
          keys={
            pluginShortcuts(editor, CommentsPlugin).find(
              ({ name }) => name === 'comment'
            )?.keys
          }
          label="Comment"
          parts={parts}
        />
      )}
      {ai && (
        <BlockMenuQuickAction
          disabled={!ai.enabled}
          finalFocus={() => {
            focusEditor(editor);
            run(ai.def.id);
          }}
          icon={ai.def.icon}
          keys={ai.def.hotkey?.(editor)}
          label={ai.def.label}
          parts={parts}
        />
      )}
      {hasPlugin(editor, 'ai') && handoff && (
        <BlockMenuQuickAction
          disabled={!hasBlocks}
          finalFocus={() => {
            if (guard && !guard('ai')) return;

            const blockIds = readBlocks(editor).flatMap(({ node }) =>
              typeof node.id === 'string' ? [node.id] : []
            );

            handoff({
              blockIds,
              selectionText: serializeAIVisibleMarkdown(editor, blockIds),
            });
          }}
          icon={<MessagesSquareIcon />}
          label="Ask in Workspace AI"
          parts={parts}
        />
      )}
    </>
  );
}

// The handle has already selected its blocks, so its extra items act on the
// selection like the context menu.
function BlockHandleMenuStart() {
  const { isEditable } = useMenuCommands();

  return (
    <DropdownMenuGroup>
      <TurnIntoItems isEditable={isEditable} parts={dropdownMenuParts} />
      <ColorItems parts={dropdownMenuParts} />
    </DropdownMenuGroup>
  );
}

// One value for every render, so providing it re-renders no block handle.
const blockHandleMenuExtension: BlockHandleMenuExtension = {
  end: <SuggestEditsItem Item={DropdownMenuItem} />,
  layout: <LayoutItems parts={dropdownMenuParts} />,
  quickActions: <QuickActionItems parts={dropdownMenuParts} />,
  start: <BlockHandleMenuStart />,
};

const CANVAS = '[data-board], [data-ink-layer]';
const openAttributeOf = (target: Element) =>
  target
    .closest('[data-editor-open-context-menu]')
    ?.getAttribute('data-editor-open-context-menu');

function BlockContextMenuWithInk({ children }: SlotProps) {
  const inkDrawActive = useViewStore(
    { key: 'ink' },
    (state: { tool?: unknown }) => state.tool !== null
  );

  return (
    <BlockContextMenuInner inkDrawActive={inkDrawActive}>
      {children}
    </BlockContextMenuInner>
  );
}

export function BlockContextMenu(props: SlotProps) {
  return hasPlugin(useEditor(), 'ink') ? (
    <BlockContextMenuWithInk {...props} />
  ) : (
    <BlockContextMenuInner inkDrawActive={false}>
      {props.children}
    </BlockContextMenuInner>
  );
}

function BlockContextMenuInner({
  children,
  inkDrawActive,
}: {
  children?: React.ReactNode;
  inkDrawActive: boolean;
}) {
  const editor = useEditor();
  const { root: activeRoot } = useActiveRoot();
  const containerRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLSpanElement>(null);
  /** What the press that comes before `contextmenu` decided, or null without one. */
  const nativeRef = React.useRef<boolean | null>(null);
  const isTouch = useCoarsePointer(resolveWindow(editor)?.document);
  const readOnly = useEditorReadOnly();
  const isOff = isTouch || readOnly || inkDrawActive;

  const blockAt = (target: Element) => {
    const element = target.closest<HTMLElement>('[data-editor-node="element"]');
    const at = element && mountedOf(editor)?.view.fromDOM(element, 0, 1);

    return { block: at ? blockOf(editor, at) : null, element };
  };
  const isSelected = ({ at, key, node, root }: Block) => {
    const selection = selectionOf(editor);
    const range = rangeOf(selection);
    const text = range && ends(range);
    if (!selection || (text?.root ?? 'main') !== (activeRoot ?? 'main')) {
      return false;
    }
    if (selection.kind === 'node') {
      return selection.mode !== 'object' && selection.keys.includes(key);
    }

    return (
      !!text &&
      text.root === root &&
      text.to >= at &&
      text.from <= at + widthOf(editor.state, node)
    );
  };
  /** Selected text and a canvas keep the browser's own menu, which can copy, look up and check spelling. */
  const keepsNative = (target: Element) => {
    if (target.closest(CANVAS)) return true;
    if (target.closest('[data-editor-prevent-deselect]')) return false;

    const { block, element } = blockAt(target);
    const selection = selectionOf(editor);
    if (
      !block ||
      !element ||
      selection?.kind === 'node' ||
      editor.state.schema.nodes[block.node.type]?.void === true
    ) {
      return false;
    }

    const native = element.ownerDocument.getSelection();
    if (
      native?.rangeCount &&
      !native.isCollapsed &&
      (native.containsNode(element, true) ||
        native.getRangeAt(0).intersectsNode(element))
    ) {
      return true;
    }

    const range = rangeOf(selection);
    if (!range || !isSelected(block)) return false;
    if (!isCollapsed(range)) return true;
    if (openAttributeOf(target) === 'true') return false;

    const editable = element.closest('[data-editor="true"]');
    const active = getActiveElement(element.ownerDocument);
    return (
      isEditorFocused(editor) &&
      !!editable &&
      active?.closest('[data-editor="true"]') === editable
    );
  };

  // The press decides, because it can move the selection before `contextmenu`.
  const onPress = React.useEffectEvent((event: MouseEvent) => {
    const { button, ctrlKey, type } = event;
    const target = elementOf(event.target);
    if (!target || (button !== 2 && !(button === 0 && ctrlKey))) {
      nativeRef.current = null;
      return;
    }
    // The mouse press that follows a pointer press has nothing to decide.
    if (type !== 'mousedown' || nativeRef.current === null) {
      nativeRef.current = keepsNative(target);
    }

    // On macOS the press also selects the word under the pointer, which would
    // replace selected blocks or a selected range.
    const selection = target.ownerDocument.getSelection();
    const isExpanded = !!selection?.rangeCount && !selection.isCollapsed;
    if (
      (!nativeRef.current || isExpanded) &&
      target.parentElement?.closest('[data-editor="true"]') &&
      !target.closest(
        '[data-editor-prevent-deselect], button, a, input, textarea, select'
      ) &&
      blockAt(target).block
    ) {
      event.preventDefault();
    }
  });

  const onContextMenu = React.useEffectEvent((event: MouseEvent) => {
    const target = elementOf(event.target);
    const native =
      !target ||
      !!target.closest(CANVAS) ||
      (nativeRef.current ?? keepsNative(target));
    nativeRef.current = null;
    // The trigger of an editor inside this one opens its own menu.
    if (
      native ||
      event.defaultPrevented ||
      target.hasAttribute('data-block-menu-trigger')
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    if (
      openAttributeOf(target) === 'false' ||
      target.getAttribute('data-editor') === 'true'
    ) {
      return;
    }

    const { block } = blockAt(target);
    if (
      block &&
      !isSelected(block) &&
      !target.closest('[data-editor-prevent-deselect]')
    ) {
      editor.update((tx) => {
        select(tx, { kind: 'node', keys: [block.key], mode: 'block' });
      });
    }
    triggerRef.current?.dispatchEvent(new MouseEvent(event.type, event));
  });

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container || isOff) return undefined;

    const life = new AbortController();
    const press = (event: MouseEvent) => onPress(event);
    const contextMenu = (event: MouseEvent) => onContextMenu(event);
    const early = { capture: true, signal: life.signal };
    container.addEventListener('pointerdown', press, early);
    container.addEventListener('mousedown', press, early);
    container.addEventListener('contextmenu', contextMenu, {
      signal: life.signal,
    });

    return () => life.abort();
  }, [isOff]);

  return (
    <ContextMenu disabled={isOff} modal={false}>
      <div
        ref={containerRef}
        className="w-full"
        onContextMenu={(event) => {
          if (readOnly && !isTouch && !inkDrawActive) event.preventDefault();
        }}
      >
        {children}
      </div>
      {/* It opens where the forwarded event points. Around the editor it would
          also catch the presses that keep the browser's own menu. */}
      <ContextMenuTrigger>
        <span ref={triggerRef} data-block-menu-trigger="" hidden />
      </ContextMenuTrigger>
      <ContextMenuContent
        className="flex max-h-[min(78dvh,640px)] w-[256px] max-w-[calc(100vw-16px)] animate-none! flex-col overflow-hidden rounded-xl border border-border/80 p-1 shadow-md transition-none! data-[state=closed]:animate-none! data-[state=open]:animate-none! data-open:animate-none! data-closed:animate-none! [&_[role^=menuitem]]:h-7 [&_[role^=menuitem]]:gap-2 [&_[role^=menuitem]]:py-0 [&_svg:not([class*=size-])]:size-4"
        data-editor-keep-selection-visible=""
        sideOffset={-16}
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor);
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
  return (
    <BlockMenuSearch footer={<BlockMenuFooter />}>
      <BlockContextMenuList />
    </BlockMenuSearch>
  );
}

function BlockContextMenuList() {
  const editor = useEditor();
  const commands = useMenuCommands();
  const { firstKey, isEditable, rows, run } = commands;
  // The hotkeys are DndPlugin's, so they show only where it binds them.
  const dndInstalled = hasPlugin(editor, DndPlugin);
  const quick = (id: string) => {
    const row = rows.find(({ def }) => def.id === id);

    return {
      disabled: !row?.enabled,
      icon: row?.def.icon,
      label: id,
      parts: contextMenuParts,
      onSelect: () => run(id),
    };
  };

  return (
    <>
      <BlockMenuHeader />
      <BlockMenuQuickActions>
        <BlockMenuQuickAction
          {...quick('Duplicate')}
          keys={dndInstalled ? DUPLICATE_BLOCK_KEYS : undefined}
        />
        <BlockMenuQuickAction
          disabled={!firstKey}
          icon={<Link2Icon />}
          keys={dndInstalled ? BLOCK_LINK_KEYS : undefined}
          label="Copy link"
          parts={contextMenuParts}
          searchLabel="Copy link to block"
          onSelect={() => {
            const block = firstKey ? blockElementOf(editor, firstKey) : null;

            if (block) void copyBlockLink(editor, block.node);
          }}
        />
        <QuickActionItems parts={contextMenuParts} />
        <BlockMenuQuickAction
          {...quick('Delete')}
          shortcut="Del"
          variant="destructive"
        />
      </BlockMenuQuickActions>
      <ContextMenuBlockSeparator />

      <ContextMenuGroup>
        <TurnIntoItems isEditable={isEditable} parts={contextMenuParts} />
        <ColorItems parts={contextMenuParts} />
        <BlockMenuLayout parts={contextMenuParts}>
          <MoveItems />
          <LayoutItems parts={contextMenuParts} />
        </BlockMenuLayout>
      </ContextMenuGroup>
      <ContextMenuBlockSeparator />

      <ContextMenuGroup>
        <SuggestEditsItem Item={ContextMenuItem} />
        <CommandItems
          commands={commands}
          group="block"
          parts={contextMenuParts}
        />
      </ContextMenuGroup>
    </>
  );
}

function MoveItems() {
  return (
    <CommandItems
      commands={useMenuCommands('layout')}
      group="move"
      parts={contextMenuParts}
    />
  );
}

function BlockHandleMenuProvider({ children }: SlotProps) {
  return (
    <BlockHandleMenuContext value={blockHandleMenuExtension}>
      {children}
    </BlockHandleMenuContext>
  );
}

export const BlockMenuKit = [
  definePlugin({
    key: 'blockMenuUi',
    build: () => [
      slotView('wrapRoot', BlockContextMenu),
      slotView('wrapRoot', BlockHandleMenuProvider),
    ],
  }),
];
