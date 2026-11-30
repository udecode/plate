'use client';

import {
  BaseBlockquotePlugin,
  BaseHeadingPlugin,
  BaseIndentPlugin,
  BaseListPlugin,
  BaseTextAlignPlugin,
  ElementApi,
} from 'platejs';
import { AIPlugin } from 'platejs/ai/react';
import { BaseLockPlugin } from 'platejs/lock';
import {
  definePlugin,
  type WrapContentProps,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useSelectionFragmentProp,
} from 'platejs/react';
import * as React from 'react';

import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/registry/components/editor/context-menu';
import { BlockHandleMenuContext } from '@/registry/components/editor/dnd';
import {
  DropdownMenuCheckboxItem,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';
import {
  getLeafFormat,
  getLeafFormatShortcutKeys,
  getRefusedLeafFormats,
  type LeafFormat,
  readBlocks,
  setLeafFormat,
  toggleBlockquote,
} from '@/registry/lib/turn-into-block';

type Value = 'askAI' | null;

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
  const quoteActive = useEditorSelector((current) => {
    const quote = current.plugin(BaseBlockquotePlugin);
    const entries = readBlocks(current);

    return (
      quote.installed &&
      entries.length > 0 &&
      entries.every(
        ([node, path]) =>
          node.type === quote.schema.type ||
          !!current.read.nodes.above({
            at: path,
            type: BaseBlockquotePlugin,
          })
      )
    );
  });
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
      ? (
          [
            ['heading-1', 'Heading 1'],
            ['heading-2', 'Heading 2'],
            ['heading-3', 'Heading 3'],
          ] as const
        ).map(([value, label]) => ({
          label,
          value,
          onSelect: () => setLeafFormat(editor, value),
        }))
      : []),
    ...(editor.plugin(BaseListPlugin).installed
      ? (
          [
            ['bulleted', 'Bulleted list'],
            ['numbered', 'Numbered list'],
            ['task', 'To-do list'],
          ] as const
        ).map(([value, label]) => ({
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
    children: React.ReactNode;
    disabled?: boolean;
    onSelect: () => void;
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

const contextMenuParts: MenuParts = {
  CheckboxItem: ContextMenuCheckboxItem,
  Group: ContextMenuGroup,
  Item: ContextMenuItem,
  RadioGroup: ContextMenuRadioGroup,
  RadioItem: ContextMenuRadioItem,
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

  return (
    <Sub>
      <SubTrigger disabled={!state.editable}>Turn into</SubTrigger>
      <SubContent className="w-48">
        <TurnIntoSubContent parts={parts} state={state} />
      </SubContent>
    </Sub>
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
      {state.indentInstalled && (
        <>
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
            Indent
          </Item>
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
            Outdent
          </Item>
        </>
      )}

      {state.numberedActive && (
        <>
          <Item
            disabled={!state.can.restartNumbering}
            onSelect={() => {
              const list = editor.plugin(BaseListPlugin);

              if (!list.installed || editor.read.view.isReadOnly()) return;

              list.update.restart();
            }}
          >
            Restart numbering
          </Item>
          <Item
            disabled={!state.can.continueNumbering}
            onSelect={() => {
              const list = editor.plugin(BaseListPlugin);

              if (!list.installed || editor.read.view.isReadOnly()) return;

              list.update.continue();
            }}
          >
            Continue numbering
          </Item>
        </>
      )}

      {state.alignInstalled && (
        <Sub>
          <SubTrigger disabled={!state.editable}>Align</SubTrigger>
          <SubContent className="w-48">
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
      <ContextMenuItem
        disabled={!admits('previous')}
        onSelect={() => {
          editor.api.transfer.move({ announce: 'Moved up', to: 'previous' });
        }}
      >
        Move up
      </ContextMenuItem>
      <ContextMenuItem
        disabled={!admits('next')}
        onSelect={() => {
          editor.api.transfer.move({ announce: 'Moved down', to: 'next' });
        }}
      >
        Move down
      </ContextMenuItem>
    </>
  );
}

/**
 * The block handle menu's extra items. The handle has already selected its
 * blocks, so they act on the selection like the context menu.
 */
function BlockHandleMenuItems() {
  const editor = useEditor();
  const state = useBlockMenuState();
  const ai = editor.plugin(AIPlugin);

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        {ai.installed && (
          <DropdownMenuItem
            disabled={!state.hasSelection}
            finalFocus={() => {
              editor.api.dom.focus();

              if (!editor.read.view.isReadOnly()) ai.api.show();
            }}
          >
            Ask AI
          </DropdownMenuItem>
        )}
        <TurnIntoItems parts={dropdownMenuParts} state={state} />
      </DropdownMenuGroup>
      {(state.indentInstalled ||
        state.alignInstalled ||
        state.numberedActive) && <DropdownMenuSeparator />}
      <FormatItems parts={dropdownMenuParts} state={state} />
    </>
  );
}

// One element for every render, so providing it re-renders no block handle.
const blockHandleMenuItems = <BlockHandleMenuItems />;

function resolveEventElement(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target;
  if (target instanceof Node) return target.parentElement;

  return null;
}

export function BlockContextMenu({ children }: WrapContentProps) {
  const editor = useEditor();
  const valueRef = React.useRef<Value>(null);
  const nativeContextMenuRef = React.useRef<boolean | null>(null);
  const [isTouch, setIsTouch] = React.useState(false);
  const readOnly = useEditorReadOnly();

  const shouldKeepNativeContextMenu = (target: Element) => {
    if (target.closest('[data-board]')) return true;

    if (
      isTouch ||
      readOnly ||
      target.closest('[data-editor-prevent-deselect]') ||
      (target as HTMLElement).dataset?.editorOpenContextMenu === 'true'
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

  React.useEffect(() => {
    const update = () => {
      setIsTouch('ontouchstart' in window || navigator.maxTouchPoints > 0);
    };

    window.addEventListener('resize', update);
    update();

    return () => {
      window.removeEventListener('resize', update);
    };
  }, []);

  return (
    <ContextMenu disabled={isTouch || readOnly} modal={false}>
      <ContextMenuTrigger
        onContextMenu={(event) => {
          if (isTouch) return;

          const { dataset } = event.target as HTMLElement;
          const disabled =
            dataset?.editor === 'true' ||
            readOnly ||
            dataset?.editorOpenContextMenu === 'false';

          if (disabled) {
            event.preventDefault();
            return;
          }

          if (
            (event.target as HTMLElement).closest(
              '[data-editor-prevent-deselect]'
            )
          ) {
            return;
          }

          const selectable = (event.target as HTMLElement).closest<HTMLElement>(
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
            <BlockHandleMenuContext value={blockHandleMenuItems}>
              {children}
            </BlockHandleMenuContext>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        className="w-64"
        onFinalFocus={(event) => {
          event.preventDefault();
          editor.api.dom.focus();

          if (valueRef.current === 'askAI') {
            const ai = editor.plugin(AIPlugin);

            if (ai.installed && !editor.read.view.isReadOnly()) {
              ai.api.show();
            }
          }

          valueRef.current = null;
        }}
      >
        <BlockContextMenuItems valueRef={valueRef} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

// Rendered only while the context menu is open, so its selectors and dry runs
// cost nothing on each edit.
function BlockContextMenuItems({
  valueRef,
}: {
  valueRef: React.RefObject<Value>;
}) {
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
  const aiInstalled = editor.plugin(AIPlugin).installed;

  return (
    <>
      <ContextMenuGroup>
        {aiInstalled && (
          <ContextMenuItem
            onSelect={() => {
              if (!editor.read.view.isReadOnly()) valueRef.current = 'askAI';
            }}
          >
            Ask AI
          </ContextMenuItem>
        )}
        <ContextMenuItem
          disabled={!can.remove}
          onSelect={() => {
            if (editor.read.view.isReadOnly()) return;

            editor.update.nodes.remove();
          }}
        >
          Delete
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!can.duplicate}
          onSelect={() => {
            if (editor.read.view.isReadOnly()) return;

            editor.update((tx) => {
              tx.blocks.duplicate();
            });
          }}
        >
          Duplicate
        </ContextMenuItem>
        <MoveItems editable={editable} />
        <ContextMenuItem
          disabled={!can.remove}
          onSelect={() => {
            if (editor.read.view.isReadOnly()) return;

            void editor.api.dom.clipboard.cut({
              at: editor.read.transfer.nodes(),
            });
          }}
        >
          Cut
        </ContextMenuItem>
        <TurnIntoItems parts={contextMenuParts} state={state} />
        {lockInstalled && (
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
            {isSelectionOwnLocked
              ? 'Unlock block'
              : isSelectionAllLocked
                ? 'Locked by parent'
                : 'Lock block'}
          </ContextMenuItem>
        )}
      </ContextMenuGroup>

      <FormatItems parts={contextMenuParts} state={state} />
    </>
  );
}

export const BlockMenuKit = [
  definePlugin('blockMenuUi', {
    slots: { wrapContent: BlockContextMenu },
  }),
];
