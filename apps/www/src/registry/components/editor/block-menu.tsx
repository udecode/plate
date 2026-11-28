'use client';

import {
  BaseBlockquotePlugin,
  BaseHeadingPlugin,
  BaseIndentPlugin,
  BaseListPlugin,
  BaseTextAlignPlugin,
  defineCommand,
  ElementApi,
  SelectionApi,
  type Element,
  type ListType,
} from 'platejs';
import { AIChatPlugin } from 'platejs/ai/react';
import { BaseLockPlugin } from 'platejs/lock';
import {
  definePlugin,
  type Editor,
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
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/registry/components/editor/dropdown-menu';

type LeafFormat = `heading-${1 | 2 | 3 | 4 | 5 | 6}` | ListType | 'text';
type Value = 'askAI' | null;

const alignItems = [
  { label: 'Default', value: 'default' },
  { label: 'Left', value: 'left' },
  { label: 'Center', value: 'center' },
  { label: 'Right', value: 'right' },
  { label: 'Justify', value: 'justify' },
] as const;

const readBlocks = (
  editor: ReturnType<typeof useEditor>
): ReturnType<ReturnType<typeof useEditor>['read']['nodes']['blocks']> => {
  const selection = editor.read.selection();

  if (
    !selection ||
    (SelectionApi.isText(selection) &&
      !editor.read.selection.isValid(selection))
  ) {
    return [];
  }

  return editor.read.nodes.blocks({ mode: 'highest' });
};

const getLeafFormat = (
  editor: ReturnType<typeof useEditor>,
  node: Element
): LeafFormat => {
  if (editor.plugin(BaseListPlugin).installed && node.listType) {
    if (node.listType === 'numbered') return 'numbered';
    if (node.listType === 'task') return 'task';

    return 'bulleted';
  }

  const heading = editor.plugin(BaseHeadingPlugin);
  const level = heading.installed ? heading.read.level(node) : undefined;

  return level === undefined ? 'text' : `heading-${level}`;
};

const turnIntoList = defineCommand<Readonly<{ type: ListType }>, Editor>(
  'block-menu:list',
  {
    build: ({ input: { type }, state }) => {
      let applied = false;
      const result = state.transaction((tx) => {
        const selection = tx.selection();

        if (!selection) return;

        const root = SelectionApi.root(selection);
        const [first, ...rest] = tx.nodes
          .blocks({ mode: 'lowest' })
          .map(([, path]) => path);

        if (
          first &&
          !tx.blocks.reset({
            at: SelectionApi.nodes([first, ...rest], {
              mode: 'block',
              ...(root ? { root } : {}),
            }),
            unset: ['level'],
          })
        ) {
          return;
        }
        applied = tx.plugin(BaseListPlugin).set({ type });
      });

      return applied ? result : false;
    },
    locate: false,
  }
);

/** The selection's block state both block menus render from. */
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
  const leafItems = [
    {
      label: 'Text',
      value: 'text' as const,
      onSelect: () => {
        if (editor.read.view.isReadOnly()) return;

        editor.update((tx) => {
          if (!tx.blocks.reset({ unset: ['level'] })) return;
          if (editor.plugin(BaseListPlugin).installed) {
            tx.plugin(BaseListPlugin).clear();
          }
        });
      },
    },
    ...(editor.plugin(BaseHeadingPlugin).installed
      ? (
          [
            ['heading-1', 'Heading 1', 1],
            ['heading-2', 'Heading 2', 2],
            ['heading-3', 'Heading 3', 3],
          ] as const
        ).map(([value, label, level]) => ({
          label,
          value,
          onSelect: () => {
            const heading = editor.plugin(BaseHeadingPlugin);

            if (!heading.installed || editor.read.view.isReadOnly()) return;

            editor.update((tx) => {
              if (!tx.plugin(BaseHeadingPlugin).setLevel(level)) return;
              if (editor.plugin(BaseListPlugin).installed) {
                tx.plugin(BaseListPlugin).clear();
              }
            });
          },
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
          onSelect: () => {
            if (
              !editor.plugin(BaseListPlugin).installed ||
              editor.read.view.isReadOnly()
            ) {
              return;
            }

            editor.update.command(turnIntoList, { type: value });
          },
        }))
      : []),
  ];

  return {
    alignInstalled: editor.plugin(BaseTextAlignPlugin).installed,
    alignValue,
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
    checked: boolean;
    children: React.ReactNode;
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
  RadioItem: React.ComponentType<{ children: React.ReactNode; value: string }>;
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
  Sub: DropdownMenuSub,
  SubContent: DropdownMenuSubContent,
  SubTrigger: DropdownMenuSubTrigger,
};

function TurnIntoItems({
  parts: { CheckboxItem, RadioGroup, RadioItem, Sub, SubContent, SubTrigger },
  state,
}: {
  parts: MenuParts;
  state: BlockMenuState;
}) {
  const editor = useEditor();

  return (
    <Sub>
      <SubTrigger disabled={!state.editable}>Turn into</SubTrigger>
      <SubContent className="w-48">
        <RadioGroup
          value={state.leafValue ?? ''}
          onValueChange={(value) => {
            state.leafItems
              .find((candidate) => candidate.value === value)
              ?.onSelect();
          }}
        >
          {state.leafItems.map((item) => (
            <RadioItem key={item.value} value={item.value}>
              {item.label}
            </RadioItem>
          ))}
        </RadioGroup>

        {state.quoteInstalled && (
          <CheckboxItem
            checked={state.quoteActive}
            onSelect={() => {
              const quote = editor.plugin(BaseBlockquotePlugin);

              if (
                !quote.installed ||
                !readBlocks(editor).length ||
                editor.read.view.isReadOnly()
              ) {
                return;
              }

              editor.update((tx) => {
                if (
                  tx.plugin(BaseBlockquotePlugin).toggle() &&
                  editor.plugin(BaseListPlugin).installed
                ) {
                  tx.plugin(BaseListPlugin).clear();
                }
              });
            }}
          >
            Blockquote
          </CheckboxItem>
        )}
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
            disabled={!state.editable}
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
            disabled={!state.editable}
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
            disabled={!state.editable}
            onSelect={() => {
              const list = editor.plugin(BaseListPlugin);

              if (!list.installed || editor.read.view.isReadOnly()) return;

              list.update.restart();
            }}
          >
            Restart numbering
          </Item>
          <Item
            disabled={!state.editable}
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
  const ai = editor.plugin(AIChatPlugin);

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

export function BlockContextMenu({ children }: WrapContentProps) {
  const editor = useEditor();
  const valueRef = React.useRef<Value>(null);
  const [isTouch, setIsTouch] = React.useState(false);
  const readOnly = useEditorReadOnly();
  const state = useBlockMenuState();
  const { editable, hasSelection } = state;
  const lockInstalled = editor.plugin(BaseLockPlugin).installed;
  const selectionLock = useEditorSelector(
    (current) => {
      const lock = current.plugin(BaseLockPlugin);
      const blocks = readBlocks(current);

      if (!lock.installed || blocks.length === 0) {
        return {
          canDuplicate: blocks.length > 0,
          isSelectionAllLocked: false,
          isSelectionOwnLocked: false,
        };
      }

      return {
        canDuplicate: !blocks.some(([, path]) =>
          path.length > 1
            ? lock.read.isLocked(path.slice(0, -1))
            : lock.read.isLocked(path) && !lock.read.isOwnLocked(path)
        ),
        isSelectionAllLocked: blocks.every(([, path]) =>
          lock.read.isLocked(path)
        ),
        isSelectionOwnLocked: lock.read.isOwnLocked(),
      };
    },
    {
      equalityFn: (a, b) =>
        a.canDuplicate === b.canDuplicate &&
        a.isSelectionAllLocked === b.isSelectionAllLocked &&
        a.isSelectionOwnLocked === b.isSelectionOwnLocked,
    }
  );
  const { canDuplicate, isSelectionAllLocked, isSelectionOwnLocked } =
    selectionLock;
  const aiInstalled = editor.plugin(AIChatPlugin).installed;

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
              if (
                event.target instanceof Element &&
                event.target.closest('[data-board]')
              ) {
                event.stopPropagation();
              }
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
            const ai = editor.plugin(AIChatPlugin);

            if (ai.installed && !editor.read.view.isReadOnly()) {
              ai.api.show();
            }
          }

          valueRef.current = null;
        }}
      >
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
            disabled={!editable}
            onSelect={() => {
              if (editor.read.view.isReadOnly()) return;

              editor.update.nodes.remove();
            }}
          >
            Delete
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!hasSelection || !canDuplicate}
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
            disabled={!editable}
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
                !hasSelection || (isSelectionAllLocked && !isSelectionOwnLocked)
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
      </ContextMenuContent>
    </ContextMenu>
  );
}

export const BlockMenuKit = [
  definePlugin('blockMenuUi', {
    slots: { wrapContent: BlockContextMenu },
  }),
];
